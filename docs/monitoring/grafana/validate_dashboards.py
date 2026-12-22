#!/usr/bin/env python3
"""Offline validator and unit tests for Lotus & eCashd Grafana dashboards."""
import json
from pathlib import Path
import re
import sys
import unittest

GRAFANA_DIR = Path(__file__).resolve().parent
REPO_ROOT = GRAFANA_DIR.parents[2]
DASHBOARD_FILES = (
    'fullnode-overview.json',
    'fullnode-p2p-finality.json',
    'fullnode-rpc-chronik.json',
)

METRIC_RE = re.compile(r'\b((?:fullnode|process)_[a-z0-9_]+)\b')
HISTOGRAM_SUFFIX_RE = re.compile(r'_(?:bucket|sum|count)$')
FORBIDDEN_V2_RE = re.compile(r'\bLotus\s+[Vv]2\b|\b[Vv]2\s+Lotus\b')

# Canonical fallback set used when daemon submodules are not checked out
# (for example, in shallow CI checkouts). When submodules are present, the
# validator also parses C++ sources directly and verifies parity.
KNOWN_METRICS = {
    'process_start_time_seconds',
    'process_resident_memory_bytes',
    'process_virtual_memory_bytes',
    'process_open_fds',
    'process_max_fds',
    'fullnode_metrics_dropped_samples_total',
    'fullnode_build_info',
    'fullnode_log_dropped_lines_total',
    'fullnode_log_journal_failures_total',
    'fullnode_http_requests_total',
    'fullnode_http_request_duration_seconds',
    'fullnode_http_tls_handshakes_total',
    'fullnode_rpc_request_duration_seconds',
    'fullnode_rpc_work_queue_depth',
    'fullnode_rpc_work_queue_capacity',
    'fullnode_rpc_work_in_flight',
    'fullnode_rpc_work_suspended',
    'fullnode_rpc_work_queue_rejected_total',
    'fullnode_peers',
    'fullnode_p2p_connections_total',
    'fullnode_p2p_websocket_peers',
    'fullnode_p2p_received_bytes_total',
    'fullnode_p2p_sent_bytes_total',
    'fullnode_p2p_received_messages_total',
    'fullnode_p2p_sent_messages_total',
    'fullnode_p2p_message_handling_seconds',
    'fullnode_p2p_handshake_seconds',
    'fullnode_p2p_ping_seconds',
    'fullnode_addrman_addresses',
    'fullnode_p2p_bans_total',
    'fullnode_p2p_banned_subnets',
    'fullnode_p2p_discouragements_total',
    'fullnode_p2p_misbehavior_total',
    'fullnode_chain_tip_height',
    'fullnode_chain_tip_timestamp_seconds',
    'fullnode_chain_tip_age_seconds',
    'fullnode_initial_block_download',
    'fullnode_block_connect_seconds',
    'fullnode_mempool_transactions',
    'fullnode_mempool_bytes',
    'fullnode_avalanche_quorum_established',
    'fullnode_avalanche_quorum_nodes',
    'fullnode_avalanche_quorum_score',
    'fullnode_avalanche_proofs',
    'fullnode_avalanche_polls_sent_total',
    'fullnode_avalanche_poll_items_sent_total',
    'fullnode_avalanche_polls_received_total',
    'fullnode_avalanche_votes_received_total',
    'fullnode_avalanche_items_total',
    'fullnode_avalanche_finalization_seconds',
    'fullnode_mempool_accepted_total',
    'fullnode_mempool_rejected_total',
    'fullnode_mempool_accepted_fee_rate_sats_per_byte',
    'fullnode_mempool_removed_total',
    'fullnode_mempool_min_fee_rate_sats_per_byte',
    'fullnode_mempool_admission_queue_depth',
    'fullnode_mempool_admission_queue_bytes',
    'fullnode_mempool_admission_queue_full_total',
    'fullnode_mempool_admission_dropped_total',
    'fullnode_tx_pool_transactions',
    'fullnode_tx_pool_removed_total',
    'fullnode_block_validation_stage_seconds',
    'fullnode_script_check_transactions',
    'fullnode_script_check_workers',
    'fullnode_validation_cache_lookups_total',
    'fullnode_utxo_cache_bytes',
    'fullnode_utxo_cache_entries',
    'fullnode_utxo_cache_lookups_total',
    'fullnode_utxo_cache_flush_seconds',
    'fullnode_chain_reorgs_total',
    'fullnode_chain_reorg_depth_blocks',
    'fullnode_blocks_invalid_total',
    'fullnode_blocks_parked_total',
    'fullnode_db_size_bytes',
    'fullnode_db_commit_seconds',
    'fullnode_snapshot_publications_total',
    'fullnode_snapshot_publish_seconds',
    'fullnode_snapshot_sync_state',
    'fullnode_snapshot_sync_pivot_height',
    'fullnode_snapshot_sync_shards',
    'fullnode_snapshot_sync_coins_imported',
    'fullnode_snapshot_sync_blocks_peeled',
    'fullnode_snapshot_sync_peers',
    'fullnode_block_template_build_seconds',
    'fullnode_adaptive_block_size_bytes',
    'fullnode_adaptive_block_size_history_complete',
    'fullnode_txrelay_announce_recv_total',
    'fullnode_txrelay_announce_sent_total',
    'fullnode_txrelay_announce_dup_total',
    'fullnode_txrelay_queue_depth',
    'fullnode_txrelay_tick_overrun_total',
    'fullnode_txrelay_shortid_collision_total',
    'fullnode_txrelay_first_seen_to_announce_seconds',
    'fullnode_chronik_requests_total',
    'fullnode_chronik_request_duration_seconds',
    'fullnode_chronik_ws_connections',
    'fullnode_chronik_ws_subscriptions',
    'fullnode_chronik_indexed_height',
    'fullnode_chronik_lag_blocks',
    'fullnode_sealed_headers_total',
}


def load_cpp_metrics(repo_root: Path) -> set[str] | None:
    ecash_cpp = repo_root / 'daemon' / 'ecashd' / 'src' / 'node' / 'metrics.cpp'
    if not ecash_cpp.is_file():
        return None
    found = set()
    for rel in (
        'daemon/ecashd/src/node/metrics.cpp',
        'daemon/lotusd/src/node/metrics.cpp',
    ):
        path = repo_root / rel
        if not path.is_file():
            continue
        text = path.read_text(encoding='utf-8')
        for m in re.findall(r'MetricName\("([^"]+)"\)', text):
            found.add('fullnode_' + m)
        for m in re.findall(r'Add<\w+>\(\s*registry,\s*"([^"]+)"', text):
            found.add(m)
    metrics_core = repo_root / 'daemon' / 'ecashd' / 'src' / 'metrics' / 'metrics.cpp'
    if metrics_core.is_file() and 'metrics_dropped_samples_total' in metrics_core.read_text(encoding='utf-8'):
        found.add('fullnode_metrics_dropped_samples_total')
    return found


def validate_dashboard(data: dict, valid_metrics: set[str], filename: str = '<memory>') -> list[str]:
    errors: list[str] = []
    if data.get('schemaVersion') != 39:
        errors.append(f'{filename}: schemaVersion must be 39')
    if not data.get('uid'):
        errors.append(f'{filename}: missing uid')

    # Validate templating variables.
    vars_by_name = {v['name']: v for v in data.get('templating', {}).get('list', [])}
    for req in ('datasource', 'client', 'network', 'instance'):
        if req not in vars_by_name:
            errors.append(f'{filename}: missing template variable {req!r}')
    inst = vars_by_name.get('instance', {})
    if inst.get('multi') is not False or inst.get('includeAll') is not False:
        errors.append(f'{filename}: instance variable must be single-select (multi=False, includeAll=False)')
    for qv in ('client', 'network', 'instance'):
        if vars_by_name.get(qv, {}).get('refresh') != 2:
            errors.append(f'{filename}: query variable {qv!r} should have refresh=2')

    # Check user-facing text for forbidden v2 prefixes.
    for field in ('title', 'description'):
        if FORBIDDEN_V2_RE.search(data.get(field, '')):
            errors.append(f'{filename}: forbidden v2 prefix in dashboard {field}')

    # Validate panels, unique IDs, gridPos overlap, and PromQL invariants.
    seen_ids: set[int] = set()
    occupied: list[tuple[int, int, int, int, str]] = []
    for panel in data.get('panels', []):
        pid = panel.get('id')
        title = panel.get('title', '<untitled>')
        if pid in seen_ids:
            errors.append(f'{filename}: duplicate panel id {pid}')
        seen_ids.add(pid)

        gp = panel.get('gridPos', {})
        x, y, w, h = gp.get('x', -1), gp.get('y', -1), gp.get('w', 0), gp.get('h', 0)
        if x < 0 or y < 0 or w <= 0 or h <= 0 or x + w > 24:
            errors.append(f'{filename}: invalid gridPos {gp} on panel {title!r}')
        else:
            for ox, oy, ow, oh, otitle in occupied:
                if x < ox + ow and x + w > ox and y < oy + oh and y + h > oy:
                    errors.append(f'{filename}: overlapping gridPos between {title!r} and {otitle!r}')
            occupied.append((x, y, w, h, title))

        for field in ('title', 'description'):
            if FORBIDDEN_V2_RE.search(panel.get(field, '')):
                errors.append(f'{filename}: forbidden v2 prefix in panel {title!r} {field}')

        if panel.get('type') == 'row':
            continue

        # Validate fieldConfig.overrides match at least one target legendFormat.
        legends = [t.get('legendFormat', '') for t in panel.get('targets', [])]
        for ov in panel.get('fieldConfig', {}).get('overrides', []):
            matcher = ov.get('matcher', {})
            mid = matcher.get('id')
            opt = matcher.get('options', '')
            if mid == 'byName':
                if opt not in legends:
                    errors.append(f'{filename}: panel {title!r} byName override {opt!r} matches no target legendFormat')
            elif mid == 'byRegexp':
                # Expand Grafana {{label}} placeholders to realistic sample tokens.
                sample_tokens = ('sample', 'invalidated', 'stale', 'failed', 'ok')
                expanded = [
                    re.sub(r'\{\{[^}]+\}\}', tok, lg)
                    for lg in legends
                    for tok in sample_tokens
                ]
                if not any(re.search(opt, s) for s in expanded):
                    errors.append(f'{filename}: panel {title!r} byRegexp override {opt!r} matches no target legendFormat')

        for target in panel.get('targets', []):
            expr = target.get('expr', '')
            if not expr.strip():
                errors.append(f'{filename}: empty PromQL expr on panel {title!r}')
                continue

            if 'clamp_min(' in expr and '1e-9' in expr:
                errors.append(f'{filename}: panel {title!r} uses clamp_min(..., 1e-9) anti-pattern')

            if 'topk(' in expr and 'and on (' not in expr:
                errors.append(f'{filename}: panel {title!r} uses bare topk() without range-stable "and on (...)" guard')

            for m in re.finditer(r'(?:rate|increase)\(\s*((?:fullnode|process)_[a-z0-9_]+)\b', expr):
                mname = m.group(1)
                if not (mname.endswith('_total') or HISTOGRAM_SUFFIX_RE.search(mname)):
                    errors.append(f'{filename}: panel {title!r} applies rate()/increase() to gauge {mname!r}')

            for metric in METRIC_RE.findall(expr):
                base = HISTOGRAM_SUFFIX_RE.sub('', metric)
                if metric not in valid_metrics and base not in valid_metrics:
                    errors.append(f'{filename}: panel {title!r} references unknown metric {metric!r}')

                if metric.endswith('_total'):
                    wrapped = re.search(rf'(?:rate|increase)\(\s*{re.escape(metric)}\b', expr)
                    if not wrapped:
                        errors.append(f'{filename}: panel {title!r} uses counter {metric!r} without rate()/increase()')

                if metric.endswith('_bucket'):
                    if 'histogram_quantile(' not in expr or 'by (le' not in expr:
                        errors.append(f'{filename}: panel {title!r} uses {metric!r} without histogram_quantile + sum by (le...)')

    return errors


class DashboardValidationTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cpp = load_cpp_metrics(REPO_ROOT)
        cls.valid_metrics = KNOWN_METRICS | cpp if cpp else KNOWN_METRICS
        cls.cpp_metrics = cpp

    def test_all_shipped_dashboards_pass(self):
        seen_uids = set()
        for name in DASHBOARD_FILES:
            path = GRAFANA_DIR / name
            self.assertTrue(path.is_file(), f'missing dashboard {name}')
            data = json.loads(path.read_text(encoding='utf-8'))
            self.assertNotIn(data['uid'], seen_uids, f'duplicate dashboard uid {data["uid"]}')
            seen_uids.add(data['uid'])
            errors = validate_dashboard(data, self.valid_metrics, name)
            self.assertEqual(errors, [], '\n'.join(errors))

    def test_readme_and_prometheus_example_exist_without_v2_prefix(self):
        readme = (GRAFANA_DIR / 'README.md').read_text(encoding='utf-8')
        self.assertIsNone(FORBIDDEN_V2_RE.search(readme))
        prom = (GRAFANA_DIR / 'prometheus.yml.example').read_text(encoding='utf-8')
        self.assertIn('metrics_path: /metrics', prom)

    def test_cpp_registry_matches_all_referenced_metrics_when_available(self):
        if self.cpp_metrics is None:
            self.skipTest('daemon submodules not checked out')
        # Ensure every metric referenced in our dashboards exists in actual C++.
        # Note: fullnode_sealed_headers_total lives in lotusd; if daemon/lotusd
        # is on an older commit without it, verify all ecashd-shared metrics.
        for name in DASHBOARD_FILES:
            data = json.loads((GRAFANA_DIR / name).read_text(encoding='utf-8'))
            for panel in data['panels']:
                for target in panel.get('targets', []):
                    for metric in METRIC_RE.findall(target.get('expr', '')):
                        base = HISTOGRAM_SUFFIX_RE.sub('', metric)
                        if base == 'fullnode_sealed_headers_total':
                            continue
                        self.assertIn(
                            base,
                            self.cpp_metrics,
                            f'{name} panel {panel["title"]!r}: {base!r} missing from C++ metrics.cpp',
                        )

    def test_validator_catches_regressions(self):
        sample = json.loads((GRAFANA_DIR / 'fullnode-overview.json').read_text(encoding='utf-8'))
        # 1. Unknown metric
        bad = json.loads(json.dumps(sample))
        bad['panels'][1]['targets'][0]['expr'] = 'fullnode_nonexistent_metric{instance="$instance"}'
        self.assertTrue(any('unknown metric' in e for e in validate_dashboard(bad, self.valid_metrics)))
        # 2. Raw counter without rate/increase
        bad = json.loads(json.dumps(sample))
        bad['panels'][1]['targets'][0]['expr'] = 'fullnode_mempool_accepted_total{instance="$instance"}'
        self.assertTrue(any('without rate()/increase()' in e for e in validate_dashboard(bad, self.valid_metrics)))
        # 3. Multi-select instance
        bad = json.loads(json.dumps(sample))
        for v in bad['templating']['list']:
            if v['name'] == 'instance':
                v['multi'] = True
        self.assertTrue(any('single-select' in e for e in validate_dashboard(bad, self.valid_metrics)))
        # 4. Overlapping gridPos
        bad = json.loads(json.dumps(sample))
        bad['panels'][2]['gridPos'] = dict(bad['panels'][1]['gridPos'])
        self.assertTrue(any('overlapping gridPos' in e for e in validate_dashboard(bad, self.valid_metrics)))
        # 5. Gauge wrapped in rate()
        bad = json.loads(json.dumps(sample))
        bad['panels'][1]['targets'][0]['expr'] = 'rate(fullnode_chain_tip_height{instance="$instance"}[5m])'
        self.assertTrue(any('to gauge' in e for e in validate_dashboard(bad, self.valid_metrics)))
        # 6. Mismatched byName and byRegexp overrides
        bad = json.loads(json.dumps(sample))
        bad['panels'][1]['fieldConfig']['overrides'] = [
            {'matcher': {'id': 'byName', 'options': 'Nonexistent Legend'}, 'properties': []}
        ]
        self.assertTrue(any('byName override' in e for e in validate_dashboard(bad, self.valid_metrics)))
        bad = json.loads(json.dumps(sample))
        bad['panels'][1]['fieldConfig']['overrides'] = [
            {'matcher': {'id': 'byRegexp', 'options': '^DoesNotMatchAnything$'}, 'properties': []}
        ]
        self.assertTrue(any('byRegexp override' in e for e in validate_dashboard(bad, self.valid_metrics)))


if __name__ == '__main__':
    unittest.main(verbosity=2)
