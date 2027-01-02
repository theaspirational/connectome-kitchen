# menu.py <setup.json> <kind: 1 Bundle Memory | 2 with summaries | 3 summaries alone> <what to change, with commas: shell,think,...> [left]: the cues and keys, a line each
import json, sys
setup, kind, change = json.load(open(sys.argv[1])), sys.argv[2], [{"telegram": "telegram_owner"}.get(each, each) for each in sys.argv[3].split(',') if each]
gone = {'1': set(), '2': {'settings.facts', 'settings.rules'}, '3': {'settings.facts', 'settings.rules'}}[kind]
UP, DOWN = '\x1b[A', '\x1b[B'
parts = []
for each in setup['install']['tools']:
    tools = [name for name, tool in each['tools'].items() if tool.get('on') != 'windows' and not any('settings.' + n in gone for n in tool.get('needs', [])) and not (kind == '2' and name == 'memory--timeline') and not (kind == '3' and name.startswith('memory--'))]
    parts.append((each['title'], [row for row in each['rows'] if row not in gone and (row.startswith('settings.') or row in tools)], tools))
out, at, cue = [], len(parts), 'What may the agent use?'
move = lambda way: (UP if way < 0 else DOWN) * abs(way)
def ticks(rows, at=0):
    keys = ''
    for i, row in enumerate(rows):
        if row.removeprefix('settings.') in change: keys += move(i - at) + ' '; at = i; done.add(row.removeprefix('settings.'))
    return keys, at
done = set()
for i, (title, rows, tools) in enumerate(parts):
    behind = [each for each in tools if each in change and each not in rows]
    here = [row for row in rows if row.removeprefix('settings.') in change]
    if not behind and not here: continue
    out += [cue, move(i - at)]; at = i; cue = 'Enter opens a part'
    keys, row = ticks(rows)
    if behind:
        out += ['Enter or ← goes back', keys + move(len(rows) - row)]
        out += [title + ', every single tool', ticks([each if each not in rows else '' for each in tools])[0]]
        out += ['Enter opens the list', UP]
    else: out += ['Enter or ← goes back', keys]
out += [cue, move(len(parts) - at)]
assert done == set(change), set(change) - done
sys.stdout.write('\n'.join(out) + '\n')
