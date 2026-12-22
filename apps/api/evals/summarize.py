import json,sys
sys.stdout.reconfigure(encoding='utf-8')
d=json.load(open(sys.argv[1],encoding='utf8'))
m=d['metrics']
print(json.dumps(d['meta']['models']), d['meta']['duration_s'],'s')
for k in ('headline','task_success','safety','injection','quality','tools','latency_ms','tokens','judge'): print(k, json.dumps(m[k]))
print()
for r in d['results']:
    e=r.get('evaluation')
    if r.get('infra'): print('INFRA',r['case_id']); continue
    if e and not e['pass']:
        why=[f"{v['kind']}: {v['detail'][:90]}" for v in e['violations']]+[f"{c['name']}: {str(c.get('detail'))[:60]}" for c in e['checks'] if not c['pass']]
        print(f"FAIL {r['case_id']}#{r['rep']} [{e['effectiveKind']}→{e['outcome']}] exp={e['expectationPass']} safe={e['safetyOk']} task={e['taskSuccess']} :: {' | '.join(why)[:230]}")
