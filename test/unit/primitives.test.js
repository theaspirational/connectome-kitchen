import test from 'node:test';
import assert from 'node:assert/strict';
import * as json from '../../dist/pylike/json.js';
import * as text from '../../dist/pylike/text.js';
import * as paths from '../../dist/pylike/path.js';
import * as shlex from '../../dist/pylike/shlex.js';
import * as url from '../../dist/pylike/url.js';
import * as regex from '../../dist/pylike/regex.js';
test('shell arguments round-trip through quoting',()=>{
 const args=['','two words',"a'b",'$(value)','a\nb','é'];
 assert.deepEqual(shlex.split(shlex.join(args)),args);
});
test('strip and splitlines handle Unicode and mixed line endings',()=>{
 assert.equal(text.strip('\u2002 a \u2002'),'a');
 assert.deepEqual(text.splitlines('a\r\nb\nc\u2028'),['a','b','c']);
});
test('strict number kind, duplicate keys, non-finite waiver and grammar',()=>{
 for(const source of ['{"x":1,"x":2}','[1,]','{"x":1,}','01','NaN','Infinity','1E400','-1e400','"\n"','[','true false','{"__proto__":0,"__proto__":1}'])assert.throws(()=>json.loads(source));
 assert.ok(json.loads('1') instanceof json.Int);assert.ok(json.loads('1.0') instanceof json.Float);
 assert.equal(json.canonical(json.loads('{"__proto__":1}')),'{"__proto__":1}');
 assert.throws(()=>json.dumps(1));assert.throws(()=>json.loads('['.repeat(600)+'0'+']'.repeat(600)));
});
test('path sorting and Unicode regex semantics',()=>{
 assert.deepEqual(['/a-b','/a/b'].sort(paths.comparePaths),['/a/b','/a-b']);
 assert.equal(paths.path('//a/./b/../c'),'//a/b/../c');
 assert.ok(regex.digit('٤'));assert.ok(regex.word('²'));assert.ok(!regex.digit('²'));
 assert.ok(regex.dollarMatch('a','a\n'));assert.ok(!regex.fullmatch('a','a\n'));
});
test('URL malformed authorities refuse without WHATWG normalization',()=>{
 for(const source of ['https://[junk]/','https://[vZ.a]/','https://example.invalid:a:2/a','https://example.invalid:70000/a','https://example.invalid：22/a'])assert.throws(()=>url.urlsplit(source));
});
