#!/usr/bin/env python3
"""Use the frozen workload with domain-correct startup flags; timed core unchanged."""
from pathlib import Path
import sys
diagnostic_net = '--audit-debug-net' in sys.argv
if diagnostic_net:
    sys.argv.remove('--audit-debug-net')
ROOT=Path(__file__).resolve().parents[3]
SCRIPTS=ROOT/'daemon/bench/workloads/scripts'
sys.path.insert(0,str(SCRIPTS))
frozen=SCRIPTS/'matched_loopback.py'
lines=frozen.read_text().splitlines()
result=[];changed=0
for line in lines:
    if diagnostic_net and line == "a.output.with_suffix('.adapted.py').write_text(code)":
        result.append("code=code.replace('\"-server=1\",', '\"-server=1\", \"-debug=net\",')")
        result.append("adaptations.append('Diagnostic network logging enabled; exclude timings from performance tables')")
    if line.startswith('code=code.replace(') and '-txreconfull=1' in line:
        result.extend([
            "has_txreconfull = any('txreconfull' in f.read_text(errors='replace') for f in (a.source/'src').glob('*.cpp'))",
            "has_hbtx = any('highbandwidthtx' in f.read_text(errors='replace') for f in (a.source/'src').glob('*.cpp'))",
            "if a.series == 'v2' and has_txreconfull:",
            '    '+line,
            'else:',
            '    extra = \'"-server=1", "-avalanche=0",\' + (\' "-highbandwidthtx=1",\' if (a.series == \'l1\' and has_hbtx) else \'\')',
            '    code=code.replace(\'"-server=1",\', extra)',
        ])
        changed+=1
    elif line.startswith('adaptations.append(') and 'Explicit current527' in line:
        result.append("adaptations.append('Domain-correct startup: native full-membership option only for V2; Avalanche disabled; frozen timed ingestion unchanged')")
    else:result.append(line)
if changed!=1:raise RuntimeError('Frozen startup adapter changed; review before running')
exec(compile('\n'.join(result)+'\n',str(frozen),'exec'),{'__name__':'__main__','__file__':str(frozen)})
