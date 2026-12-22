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
    if line.startswith('if a.series == \'v2\':') or (line.startswith('code=code.replace(') and '-txreconfull=1' in line):
        result.append(line)
        if line.startswith('if a.series == \'v2\':'):
            changed += 1
    elif line.startswith('    code=code.replace(') and '-avalanche=0' in line:
        result.extend([
            line,
            'else:',
            "    import subprocess as _sp",
            "    _help = _sp.run([str(a.daemon), '-help'], capture_output=True, text=True).stdout",
            "    has_hbtx = '-highbandwidthtx' in _help",
            "    has_adaptive = '-adaptiveblocksize' in _help",
            '    extra = \'"-server=1", "-avalanche=0",\' + (\' "-highbandwidthtx=1",\' if has_hbtx else \'\')',
            '    code=code.replace(\'"-server=1",\', extra)',
            "    if not has_adaptive: code=code.replace('\"-adaptiveblocksize=1\",', '')",
        ])
    elif line.startswith('adaptations.append(') and 'Explicit current527' in line:
        result.append("adaptations.append('Domain-correct startup: native full-membership option only for V2; Avalanche disabled; frozen timed ingestion unchanged')")
    else:result.append(line)
if changed!=1:raise RuntimeError('Frozen startup adapter changed; review before running')
exec(compile('\n'.join(result)+'\n',str(frozen),'exec'),{'__name__':'__main__','__file__':str(frozen)})
