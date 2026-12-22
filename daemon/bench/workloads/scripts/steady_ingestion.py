"""Version 2 throughput measurement: warmed workers, bounded disk fixtures, >=5s.

Transaction construction/signing and fixture warming never run on the timed path.
The client and disk-read costs remain part of end-to-end RPC throughput and are
reported; an exhausted fixture is an error, never a shorter measurement.
"""
import array
import concurrent.futures
import hashlib
import http.client
import json
import mmap
import os
from pathlib import Path
import struct
import subprocess
import sys
import threading
import time


_MP_GETMEMPOOLINFO = b'{"jsonrpc":"2.0","id":1,"method":"getmempoolinfo","params":[]}'
_MP_GETBLOCKCHAININFO = b'{"jsonrpc":"2.0","id":1,"method":"getblockchaininfo","params":[]}'


def _run_reader_subprocess(host, port, auth_header):
    """Run one reader worker in its own Python process (no GIL contention)."""
    headers = {'Authorization': auth_header, 'Content-Type': 'application/json'}
    conn = http.client.HTTPConnection(host, int(port), timeout=180)
    stop_ev = threading.Event()

    def call_raw(body):
        conn.request('POST', '/', body, headers)
        reply = json.loads(conn.getresponse().read())
        if reply.get('error'):
            raise RuntimeError(str(reply['error']))
        return reply['result']

    try:
        call_raw(_MP_GETMEMPOOLINFO)
        call_raw(_MP_GETBLOCKCHAININFO)
        sys.stdout.write('READY\n')
        sys.stdout.flush()
        line = sys.stdin.readline()
        if not line or line.strip() != 'GO':
            return

        def watch_stop():
            sys.stdin.readline()
            stop_ev.set()

        watcher = threading.Thread(target=watch_stop, daemon=True)
        watcher.start()

        bins = [0] * 10002
        pairs = 0
        while not stop_ev.is_set():
            started = time.perf_counter()
            call_raw(_MP_GETMEMPOOLINFO)
            call_raw(_MP_GETBLOCKCHAININFO)
            elapsed = time.perf_counter() - started
            if stop_ev.is_set():
                break
            bins[min(10001, int(elapsed * 100000))] += 1
            pairs += 1
        sys.stdout.write(json.dumps({'pairs': pairs, 'bins': bins}) + '\n')
        sys.stdout.flush()
    finally:
        conn.close()


def _run_writer_subprocess(fixture_path, idx_path, warm_start, warm_count,
                           timed_start, timed_count, mode, batch_size,
                           host, port, auth_header, seconds, pilot_flag):
    """Run one writer worker in its own Python process (no GIL contention)."""
    headers = {'Authorization': auth_header, 'Content-Type': 'application/json'}
    conn = http.client.HTTPConnection(host, int(port), timeout=180)
    pilot = bool(int(pilot_flag))
    batch_size = int(batch_size)
    warm_start = int(warm_start)
    warm_count = int(warm_count)
    timed_start = int(timed_start)
    timed_count = int(timed_count)
    seconds = float(seconds)

    offsets = array.array('Q')
    offsets.frombytes(Path(idx_path).read_bytes())
    f = open(fixture_path, 'rb')
    mapping = mmap.mmap(f.fileno(), 0, access=mmap.ACCESS_READ)

    def read_rows(pos, n):
        t0 = time.perf_counter()
        rows = []
        for idx in range(pos, pos + n):
            off = offsets[idx]
            length = struct.unpack_from('<I', mapping, off)[0]
            rows.append(mapping[off + 4:off + 4 + length].decode('ascii'))
        return rows, time.perf_counter() - t0

    def rpc_request(payload):
        conn.request('POST', '/', json.dumps(payload), headers)
        reply = json.loads(conn.getresponse().read())
        for item in reply if isinstance(reply, list) else [reply]:
            if item.get('error'):
                raise RuntimeError(str(item['error']))
        return reply

    def submit_rows(rows):
        if mode == 'individual':
            if len(rows) != 1:
                raise ValueError('Individual mode accepts one transaction per request')
            return rpc_request({'jsonrpc': '2.0', 'id': 1,
                                'method': 'sendrawtransaction', 'params': [rows[0]]})
        if mode == 'json_array':
            return rpc_request([{'jsonrpc': '2.0', 'id': i,
                                 'method': 'sendrawtransaction', 'params': [raw]}
                                for i, raw in enumerate(rows)])
        if mode == 'dedicated_batch':
            reply = rpc_request({'jsonrpc': '2.0', 'id': 1,
                                 'method': 'submitrawtxbatch', 'params': [rows]})['result']
            if not reply.get('accepted'):
                raise RuntimeError('Dedicated batch rejected: ' + json.dumps(reply))
            results, txids = reply.get('results', []), reply.get('txids', [])
            if (len(results) != len(rows) or len(txids) != len(rows)
                    or len(set(txids)) != len(rows)
                    or any(item.get('allowed') is not True for item in results)
                    or [item.get('txid') for item in results] != txids):
                raise RuntimeError('Dedicated batch reply does not prove every requested transaction accepted')
            return reply
        raise ValueError('Unknown ingestion mode')

    try:
        rpc_request({'jsonrpc': '2.0', 'id': 1, 'method': 'getblockchaininfo', 'params': []})
        pos = warm_start
        warm_end = warm_start + warm_count
        while pos < warm_end:
            n = min(batch_size, warm_end - pos)
            rows, _ = read_rows(pos, n)
            submit_rows(rows)
            pos += n
        sys.stdout.write('READY\n')
        sys.stdout.flush()
        line = sys.stdin.readline()
        if not line or line.strip() != 'GO':
            return

        start = time.perf_counter()
        deadline = start + seconds
        pos = timed_start
        timed_end = timed_start + timed_count
        count = 0
        requests = 0
        read_seconds = 0.0
        while time.perf_counter() < deadline:
            if pos + batch_size > timed_end:
                if pilot:
                    break
                raise FixtureExhausted('Prepared transaction fixture exhausted')
            rows, dt = read_rows(pos, batch_size)
            read_seconds += dt
            pos += batch_size
            submit_rows(rows)
            count += len(rows)
            requests += 1
        finished = time.perf_counter()
        sys.stdout.write(json.dumps({
            'count': count, 'requests': requests,
            'elapsed': finished - start, 'read_seconds': read_seconds,
        }) + '\n')
        sys.stdout.flush()
    finally:
        conn.close()
        mapping.close()
        f.close()


class FixtureExhausted(RuntimeError):
    pass


def histogram_percentiles(histogram):
    total = sum(histogram)
    result = {'overflow_count': histogram[-1], 'overflow_min_ms': (len(histogram) - 1) * 0.01}
    for percentile in (50, 95, 99):
        target = max(1, (total * percentile + 99) // 100)
        cumulative = 0
        for index, count in enumerate(histogram):
            cumulative += count
            if cumulative >= target:
                result[f'p{percentile}_ms'] = None if index == len(histogram) - 1 else index * 0.01
                if index == len(histogram) - 1:
                    result[f'p{percentile}_ms_lower_bound'] = index * 0.01
                break
    return result


class DiskFixture:
    def __init__(self, path, max_bytes=512 * 1024 * 1024):
        self.path = Path(path)
        self.max_bytes = max_bytes
        self.offsets = array.array('Q')
        self.digest = hashlib.sha256()
        self.file = self.path.open('w+b')
        self.mapping = None
        self.index = 0
        self.lock = threading.Lock()
        self.read_seconds = 0.0

    def append(self, raw):
        encoded = raw.encode('ascii')
        if self.file.tell() + len(encoded) + 4 > self.max_bytes:
            raise ValueError('Fixture exceeds declared disk budget')
        self.offsets.append(self.file.tell())
        self.file.write(struct.pack('<I', len(encoded)))
        self.file.write(encoded)
        self.digest.update(encoded)

    def seal(self):
        self.file.flush()
        self.mapping = mmap.mmap(self.file.fileno(), 0, access=mmap.ACCESS_READ)
        # Touch every page outside the timer; OS eviction is still possible.
        for offset in range(0, len(self.mapping), 4096):
            self.mapping[offset]

    def take(self, count):
        started = time.perf_counter()
        with self.lock:
            if self.index >= len(self.offsets):
                raise FixtureExhausted('Distinct presigned fixture exhausted before deadline')
            begin = self.index
            self.index = min(self.index + count, len(self.offsets))
            offsets = self.offsets[begin:self.index]
        result = []
        for offset in offsets:
            length = struct.unpack_from('<I', self.mapping, offset)[0]
            result.append(self.mapping[offset + 4:offset + 4 + length].decode('ascii'))
        elapsed = time.perf_counter() - started
        with self.lock:
            self.read_seconds += elapsed
        return result

    def close(self):
        if self.mapping is not None:
            self.mapping.close()
        self.file.close()


def submit(client, mode, rows):
    if mode == 'individual':
        if len(rows) != 1:
            raise ValueError('Individual RPC means one transaction per call')
        return client.call('sendrawtransaction', [rows[0]])
    if mode == 'json_array':
        return client.request([{'jsonrpc': '2.0', 'id': i,
                                'method': 'sendrawtransaction', 'params': [raw]}
                               for i, raw in enumerate(rows)])
    if mode == 'dedicated_batch':
        reply = client.call('submitrawtxbatch', [rows])
        if not reply.get('accepted'):
            raise RuntimeError('Dedicated batch rejected: ' + json.dumps(reply))
        results, txids = reply.get('results', []), reply.get('txids', [])
        if (len(results) != len(rows) or len(txids) != len(rows)
                or len(set(txids)) != len(rows)
                or any(item.get('allowed') is not True for item in results)
                or [item.get('txid') for item in results] != txids):
            raise RuntimeError('Dedicated batch reply does not prove every requested transaction accepted')
        return reply
    raise ValueError('Unknown ingestion mode')


def measure(fixture, client_factory, mode, batch_size, seconds=5.0, workers=8,
            reader_workers=0, warmup_batches=2, clock=time.perf_counter, pilot=False,
            on_started=None, progress_every=0, before_started=None,
            reader_endpoint=None, writer_endpoints=None):
    if seconds < 5 and not pilot:
        raise ValueError('Throughput measurement must last at least five seconds')
    if not isinstance(progress_every, int) or progress_every < 0:
        raise ValueError('Progress interval must be a nonnegative transaction count')
    use_mp_readers = bool(reader_workers and reader_endpoint is not None)
    use_mp_writers = bool(writer_endpoints is not None and not progress_every)
    if use_mp_writers:
        if len(writer_endpoints) != workers:
            raise ValueError('writer_endpoints length must match workers')
        idx_path = fixture.path.with_suffix('.idx')
        idx_path.write_bytes(fixture.offsets.tobytes())
        total_txs = len(fixture.offsets)
        warm_per_worker = warmup_batches * batch_size
        total_warm = warm_per_worker * workers
        if total_warm > total_txs:
            raise FixtureExhausted('Prepared transaction fixture exhausted during warmup')
        rem = total_txs - total_warm
        # Give every worker an equal multiple of batch_size from the remaining fixture.
        total_batches = rem // batch_size
        base_batches = total_batches // workers
        extra_batches = total_batches % workers
        script_path = str(Path(__file__).resolve())
        writer_procs = []
        w_pos = total_warm
        for i in range(workers):
            host, port, auth_header, node_idx = writer_endpoints[i]
            w_batches = base_batches + (1 if i < extra_batches else 0)
            w_count = w_batches * batch_size
            p = subprocess.Popen(
                [sys.executable, script_path, '--writer-worker',
                 str(fixture.path), str(idx_path),
                 str(i * warm_per_worker), str(warm_per_worker),
                 str(w_pos), str(w_count),
                 mode, str(batch_size), host, str(port), auth_header,
                 repr(seconds), '1' if pilot else '0'],
                stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
            )
            writer_procs.append((p, node_idx))
            w_pos += w_count
        mp_procs = []
        if use_mp_readers:
            r_host, r_port, r_auth = reader_endpoint
            for _ in range(reader_workers):
                p = subprocess.Popen(
                    [sys.executable, script_path, '--reader-worker', r_host, str(r_port), r_auth],
                    stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
                )
                mp_procs.append(p)
        try:
            for p, _ in writer_procs:
                ready = p.stdout.readline().strip()
                if ready != 'READY':
                    err = p.stderr.read()
                    raise RuntimeError(f'Writer worker failed during warmup: {ready!r} {err}')
            for p in mp_procs:
                ready = p.stdout.readline().strip()
                if ready != 'READY':
                    err = p.stderr.read()
                    raise RuntimeError(f'Reader worker failed during warmup: {ready!r} {err}')
            if before_started is not None:
                before_started()
            host_before = {'utc_ns': time.time_ns(), 'load_average': os.getloadavg()}
            cpu_before = time.process_time()
            start_mono = clock()
            for p in mp_procs:
                p.stdin.write('GO\n')
                p.stdin.flush()
            for p, _ in writer_procs:
                p.stdin.write('GO\n')
                p.stdin.flush()
            if on_started is not None:
                on_started(start_mono, host_before['utc_ns'], total_warm)
            w_results = []
            for p, node_idx in writer_procs:
                line = p.stdout.readline()
                p.wait(timeout=180)
                if not line:
                    err = p.stderr.read()
                    raise RuntimeError(f'Writer worker exited without result: {err}')
                payload = json.loads(line)
                w_results.append((payload['count'], payload['requests'], payload['elapsed'],
                                  payload['read_seconds'], node_idx))
            end_mono = clock()
        finally:
            for p in mp_procs:
                try:
                    p.stdin.write('STOP\n')
                    p.stdin.flush()
                except Exception:
                    pass
            for p, _ in writer_procs:
                if p.poll() is None:
                    p.terminate()
            try:
                idx_path.unlink()
            except OSError:
                pass
        reader_values = []
        for p in mp_procs:
            line = p.stdout.readline()
            p.wait(timeout=30)
            if not line:
                err = p.stderr.read()
                raise RuntimeError(f'Reader worker exited without result: {err}')
            payload = json.loads(line)
            reader_values.append((payload['pairs'], payload['bins']))
        elapsed = end_mono - start_mono
        if elapsed < seconds and not pilot:
            raise RuntimeError('Measured ingestion interval is shorter than requested')
        count = sum(v[0] for v in w_results)
        result = {'schema_version': 2, 'measurement': 'untimed-sizing-pilot' if pilot else 'steady-state-v2',
                  'mode': mode, 'batch_size': batch_size, 'workers': workers,
                  'warmup_fixture_count': total_warm,
                  'tx_count': count, 'request_count': sum(v[1] for v in w_results),
                  'per_writer': [{'accepted_count': v[0], 'request_count': v[1],
                                  'node_index': v[4]} for v in w_results],
                  'seconds': elapsed, 'target_seconds': seconds, 'tps': count / elapsed,
                  'started_monotonic': start_mono, 'finished_monotonic': end_mono,
                  'warmup_batches_per_worker': warmup_batches,
                  'fixture_count': len(fixture.offsets),
                  'completion_progress': [],
                  'completion_progress_interval': progress_every,
                  'fixture_sha256': fixture.digest.hexdigest(),
                  'fixture_index_bytes': len(fixture.offsets) * fixture.offsets.itemsize,
                  'fixture_mapped_bytes': len(fixture.mapping),
                  'fixture_read_worker_seconds': sum(v[3] for v in w_results),
                  'client_cpu_seconds': time.process_time() - cpu_before,
                  'host_before': host_before,
                  'host_after': {'utc_ns': time.time_ns(), 'load_average': os.getloadavg()},
                  'client_scope': 'multiprocess RPC plus client JSON, bounded mmap reads; no Python GIL contention'}
        if reader_workers:
            pairs = sum(v[0] for v in reader_values)
            bins = [sum(v[1][i] for v in reader_values) for i in range(10002)]
            result['loaded_read'] = {'workers': reader_workers, 'pairs': pairs,
                                     'rpc_calls': pairs * 2, 'writer_window_seconds': elapsed,
                                     'rpc_per_second': pairs * 2 / elapsed,
                                     'latency_unit': 'two sequential RPCs',
                                     'histogram_bin_ms': 0.01, 'histogram_overflow_ms': 100.01,
                                     'histogram': bins, **histogram_percentiles(bins)}
        return result
    progress_lock = threading.Lock()
    progress_count = [0]
    progress_rows = []
    barrier = threading.Barrier(workers + (0 if use_mp_readers else reader_workers) + 1)
    go = threading.Event()
    stop = threading.Event()
    timing = {}
    finish_lock = threading.Lock()
    remaining_writers = [workers]

    def writer(_):
        client = client_factory()
        try:
            client.call('getblockchaininfo')
            # Persistent worker threads and their actual ingestion connections.
            for _ in range(warmup_batches):
                submit(client, mode, fixture.take(batch_size))
            barrier.wait()
            go.wait()
            count = requests = 0
            while not stop.is_set() and clock() < timing['deadline']:
                try:
                    rows = fixture.take(batch_size)
                except FixtureExhausted:
                    if pilot:
                        break
                    raise
                submit(client, mode, rows)
                count += len(rows)
                requests += 1
                if progress_every:
                    with progress_lock:
                        previous = progress_count[0]
                        progress_count[0] += len(rows)
                        if progress_count[0] // progress_every > previous // progress_every:
                            progress_rows.append({'completed_transactions': progress_count[0],
                                                  'elapsed_seconds': clock() - timing['start']})
                            print('[completion-progress] '+json.dumps(progress_rows[-1]), flush=True)
            finished = clock()
            with finish_lock:
                remaining_writers[0] -= 1
                if remaining_writers[0] == 0:
                    stop.set()
            return count, requests, finished, getattr(client, 'node_index', None)
        except BaseException:
            barrier.abort()
            stop.set()
            go.set()
            raise

    def reader(_):
        client = client_factory()
        try:
            client.call('getmempoolinfo')
            client.call('getblockchaininfo')
            barrier.wait()
            go.wait()
            count = 0
            histogram = [0] * 10002
            while not stop.is_set():
                started = clock()
                client.call('getmempoolinfo')
                client.call('getblockchaininfo')
                elapsed = clock() - started
                if stop.is_set():
                    break
                histogram[min(10001, int(elapsed * 100000))] += 1
                count += 1
            return count, histogram
        except BaseException:
            barrier.abort()
            stop.set()
            go.set()
            raise

    mp_procs = []
    if use_mp_readers:
        host, port, auth_header = reader_endpoint
        script_path = str(Path(__file__).resolve())
        for _ in range(reader_workers):
            p = subprocess.Popen(
                [sys.executable, script_path, '--reader-worker', host, str(port), auth_header],
                stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
            )
            mp_procs.append(p)

    with concurrent.futures.ThreadPoolExecutor(
        max_workers=workers + (0 if use_mp_readers else reader_workers)
    ) as pool:
        writers = [pool.submit(writer, i) for i in range(workers)]
        readers = [] if use_mp_readers else [pool.submit(reader, i) for i in range(reader_workers)]
        try:
            barrier.wait()
            if use_mp_readers:
                for p in mp_procs:
                    ready = p.stdout.readline().strip()
                    if ready != 'READY':
                        err = p.stderr.read()
                        raise RuntimeError(f'Reader worker failed during warmup: {ready!r} {err}')
            if before_started is not None:
                before_started()
            host_before = {'utc_ns': time.time_ns(), 'load_average': os.getloadavg()}
            read_before = fixture.read_seconds
            cpu_before = time.process_time()
            warmup_fixture_count = getattr(fixture, 'index', None)
            timing['start'] = clock()
            timing['deadline'] = timing['start'] + seconds
            if use_mp_readers:
                for p in mp_procs:
                    p.stdin.write('GO\n')
                    p.stdin.flush()
            go.set()
            if on_started is not None:
                on_started(timing['start'], host_before['utc_ns'], warmup_fixture_count)
            values = [future.result() for future in writers]
        finally:
            stop.set()
            go.set()
            if use_mp_readers:
                for p in mp_procs:
                    try:
                        p.stdin.write('STOP\n')
                        p.stdin.flush()
                    except Exception:
                        pass
        if use_mp_readers:
            reader_values = []
            for p in mp_procs:
                line = p.stdout.readline()
                p.wait(timeout=30)
                if not line:
                    err = p.stderr.read()
                    raise RuntimeError(f'Reader worker exited without result: {err}')
                payload = json.loads(line)
                reader_values.append((payload['pairs'], payload['bins']))
        else:
            reader_values = [future.result() for future in readers]
    end = max(value[2] for value in values)
    client_cpu_seconds = time.process_time() - cpu_before
    elapsed = end - timing['start']
    if elapsed < seconds and not pilot:
        raise RuntimeError('Measured ingestion interval is shorter than requested')
    count = sum(value[0] for value in values)
    result = {'schema_version': 2, 'measurement': 'untimed-sizing-pilot' if pilot else 'steady-state-v2',
              'mode': mode, 'batch_size': batch_size, 'workers': workers,
              'warmup_fixture_count': warmup_fixture_count,
              'tx_count': count, 'request_count': sum(value[1] for value in values),
              'per_writer': [{'accepted_count': value[0], 'request_count': value[1],
                              'node_index': value[3]} for value in values],
              'seconds': elapsed, 'target_seconds': seconds, 'tps': count / elapsed,
              'started_monotonic': timing['start'], 'finished_monotonic': end,
              'warmup_batches_per_worker': warmup_batches,
              'fixture_count': len(fixture.offsets),
              'completion_progress': progress_rows,
              'completion_progress_interval': progress_every,
              'fixture_sha256': fixture.digest.hexdigest(),
              'fixture_index_bytes': len(fixture.offsets) * fixture.offsets.itemsize,
              'fixture_mapped_bytes': len(fixture.mapping),
              'fixture_read_worker_seconds': fixture.read_seconds - read_before,
              'client_cpu_seconds': client_cpu_seconds,
              'host_before': host_before,
              'host_after': {'utc_ns': time.time_ns(), 'load_average': os.getloadavg()},
              'client_scope': 'RPC plus client JSON, bounded mmap reads and scheduling; no signing/funding/thread or connection startup'}
    if reader_workers:
        pairs = sum(value[0] for value in reader_values)
        bins = [sum(value[1][i] for value in reader_values) for i in range(10002)]
        result['loaded_read'] = {'workers': reader_workers, 'pairs': pairs,
                                 'rpc_calls': pairs * 2, 'writer_window_seconds': elapsed,
                                 'rpc_per_second': pairs * 2 / elapsed,
                                 'latency_unit': 'two sequential RPCs',
                                 'histogram_bin_ms': 0.01, 'histogram_overflow_ms': 100.01,
                                 'histogram': bins, **histogram_percentiles(bins)}
    return result


def measure_reads(client_factory, seconds=5.0, workers=12, reader_endpoint=None):
    if seconds < 5:
        raise ValueError('Read measurement must last at least five seconds')
    if reader_endpoint is not None:
        host, port, auth_header = reader_endpoint
        script_path = str(Path(__file__).resolve())
        mp_procs = [
            subprocess.Popen(
                [sys.executable, script_path, '--reader-worker', host, str(port), auth_header],
                stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
            )
            for _ in range(workers)
        ]
        try:
            for p in mp_procs:
                ready = p.stdout.readline().strip()
                if ready != 'READY':
                    err = p.stderr.read()
                    raise RuntimeError(f'Reader worker failed during warmup: {ready!r} {err}')
            host_before = {'utc_ns': time.time_ns(), 'load_average': os.getloadavg()}
            start = time.perf_counter()
            for p in mp_procs:
                p.stdin.write('GO\n')
                p.stdin.flush()
            time.sleep(seconds)
            elapsed = time.perf_counter() - start
        finally:
            for p in mp_procs:
                try:
                    p.stdin.write('STOP\n')
                    p.stdin.flush()
                except Exception:
                    pass
        values = []
        for p in mp_procs:
            line = p.stdout.readline()
            p.wait(timeout=30)
            if not line:
                err = p.stderr.read()
                raise RuntimeError(f'Reader worker exited without result: {err}')
            payload = json.loads(line)
            values.append((payload['pairs'], payload['bins']))
        count = sum(v[0] for v in values)
        bins = [sum(v[1][i] for v in values) for i in range(10002)]
        return {'seconds': elapsed, 'workers': workers, 'pairs': count, 'rpc_calls': 2 * count,
                'rpc_per_second': 2 * count / elapsed, 'latency_unit': 'two sequential RPCs',
                'histogram_bin_ms': 0.01, 'histogram_overflow_ms': 100.01,
                'histogram': bins, **histogram_percentiles(bins), 'host_before': host_before,
                'host_after': {'utc_ns': time.time_ns(), 'load_average': os.getloadavg()}}
    barrier = threading.Barrier(workers + 1)
    go = threading.Event()
    timing = {}

    def reader(_):
        client = client_factory()
        try:
            client.call('getmempoolinfo')
            client.call('getblockchaininfo')
            barrier.wait()
            go.wait()
            bins = [0] * 10002
            pairs = 0
            while time.perf_counter() < timing['deadline']:
                started = time.perf_counter()
                client.call('getmempoolinfo')
                client.call('getblockchaininfo')
                elapsed = time.perf_counter() - started
                bins[min(10001, int(elapsed * 100000))] += 1
                pairs += 1
            return pairs, bins, time.perf_counter()
        except BaseException:
            barrier.abort()
            go.set()
            raise

    with concurrent.futures.ThreadPoolExecutor(max_workers=workers) as pool:
        futures = [pool.submit(reader, i) for i in range(workers)]
        barrier.wait()
        host_before = {'utc_ns': time.time_ns(), 'load_average': os.getloadavg()}
        timing['start'] = time.perf_counter()
        timing['deadline'] = timing['start'] + seconds
        go.set()
        values = [future.result() for future in futures]
    elapsed = max(value[2] for value in values) - timing['start']
    count = sum(value[0] for value in values)
    bins = [sum(value[1][i] for value in values) for i in range(10002)]
    return {'seconds': elapsed, 'workers': workers, 'pairs': count, 'rpc_calls': 2 * count,
            'rpc_per_second': 2 * count / elapsed, 'latency_unit': 'two sequential RPCs',
            'histogram_bin_ms': 0.01, 'histogram_overflow_ms': 100.01,
            'histogram': bins, **histogram_percentiles(bins), 'host_before': host_before,
            'host_after': {'utc_ns': time.time_ns(), 'load_average': os.getloadavg()}}


if __name__ == '__main__' and len(sys.argv) == 5 and sys.argv[1] == '--reader-worker':
    _run_reader_subprocess(sys.argv[2], sys.argv[3], sys.argv[4])
elif __name__ == '__main__' and len(sys.argv) == 15 and sys.argv[1] == '--writer-worker':
    _run_writer_subprocess(*sys.argv[2:])
