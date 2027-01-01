import re, sys
s = open(sys.argv[1], 'rb').read().decode('utf8', 'replace')
s = re.sub(r'\x1b\][^\x07\x1b]*(\x07|\x1b\\)?', '', s)
s = re.sub(r'\x1b\[[0-9;?]*[Hf]', '\n', s)
s = re.sub(r'\x1b\[[0-9;?<>=]*[ -/]*[@-~]|\x1b.', '', s)
seen = []
for line in re.split(r'[\r\n]+| {8,}', s):
    line = line.strip()
    if line and line not in seen: seen.append(line)
print('\n'.join(seen))
