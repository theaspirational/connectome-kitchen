export const pad = (size) => Buffer.alloc((512 - (size % 512)) % 512);
export function header(name = 'package/file.js', size = 0, kind = '0', patches = []) {
  const block = Buffer.alloc(512);
  for (const [offset, data] of [
    [0, name],
    [100, '0000644\0' + '0000000\0' + '0000000\0'],
    [124, size.toString(8).padStart(11, '0') + '\0' + '00000000000\0'],
    [148, '        '],
    [156, kind],
    [257, 'ustar\0' + '00'],
    ...patches,
  ])
    Buffer.from(data).copy(block, offset);
  block.write(
    block
      .reduce((s, n) => s + n, 0)
      .toString(8)
      .padStart(6, '0') + '\0 ',
    148,
  );
  return block;
}
export function member(name, data, kind) {
  const bytes = Buffer.from(data);
  return Buffer.concat([header(name, bytes.length, kind), bytes, pad(bytes.length)]);
}
