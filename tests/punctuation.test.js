// 画面の文の句読点の検査．利用者に見える文は「、」「。」に統一する（2026-12-18 のユーザーの指示）．
// 対象は HTML のコメント・style の外，JS と連絡のフォーム（create_form.gs）の文字列，画面に出る JSON（変更履歴・運賃・路線）．
// コードのコメントは利用者に見えないため対象にしない．
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const PUB = path.join(ROOT, 'public');
const BAD = /[，．]/;

// JS の文字列（'…'・"…"・`…`）の中身を返す．コメントと正規表現のリテラルは読み飛ばす
function jsStrings(src) {
  const out = [];
  let i = 0, prev = '';
  while (i < src.length) {
    const c = src[i];
    if (src.startsWith('//', i)) { const j = src.indexOf('\n', i); i = j < 0 ? src.length : j; continue; }
    if (src.startsWith('/*', i)) { const j = src.indexOf('*/', i + 2); i = j < 0 ? src.length : j + 2; continue; }
    if (c === "'" || c === '"' || c === '`') {
      let j = i + 1;
      while (j < src.length && src[j] !== c) j += src[j] === '\\' ? 2 : 1;
      out.push(src.slice(i + 1, j)); i = j + 1; prev = c; continue;
    }
    if (c === '/' && ('(,=:[!&|?{};+-*%<>~^'.includes(prev) || prev === '' || /(return|typeof|case)\s*$/.test(src.slice(Math.max(0, i - 10), i)))) {
      let j = i + 1, cls = false;
      while (j < src.length && (cls || src[j] !== '/') && src[j] !== '\n') {
        if (src[j] === '\\') j++; else if (src[j] === '[') cls = true; else if (src[j] === ']') cls = false;
        j++;
      }
      i = j + 1; prev = 'a'; continue;
    }
    if (!/\s/.test(c)) prev = c;
    i++;
  }
  return out;
}

function htmlTexts(src) {
  const parts = src.split(/(<!--[\s\S]*?-->|<style\b[\s\S]*?<\/style>|<script\b[^>]*>[\s\S]*?<\/script>)/);
  return parts.flatMap(p => p.startsWith('<!--') || p.startsWith('<style') ? []
    : p.startsWith('<script') ? jsStrings(p.replace(/^<script\b[^>]*>|<\/script>$/g, '')) : [p]);
}

function badLines(texts) {
  return texts.filter(t => BAD.test(t)).map(t => t.slice(0, 60));
}

test('JS の文字列の検査は、コメントと正規表現を除き文字列だけを拾う', () => {
  const s = "// コメント，\n/* 長い．コメント */ const a = '文字，列'; const r = /[，．]/; f(\"二つ目．\");";
  assert.deepStrictEqual(jsStrings(s), ['文字，列', '二つ目．']);
});

test('HTML の画面の文に「，」「．」が無い', () => {
  const bad = fs.readdirSync(PUB).filter(f => f.endsWith('.html'))
    .flatMap(f => badLines(htmlTexts(fs.readFileSync(path.join(PUB, f), 'utf8'))).map(t => `${f}: ${t}`));
  assert.deepStrictEqual(bad, []);
});

test('JS と連絡のフォームの文字列に「，」「．」が無い', () => {
  const files = fs.readdirSync(path.join(PUB, 'js')).filter(f => f.endsWith('.js')).map(f => path.join(PUB, 'js', f))
    .concat([path.join(ROOT, 'tools', 'report-form', 'create_form.gs')]);
  const bad = files.flatMap(f => badLines(jsStrings(fs.readFileSync(f, 'utf8'))).map(t => `${path.basename(f)}: ${t}`));
  assert.deepStrictEqual(bad, []);
});

test('画面に出る JSON に「，」「．」が無い', () => {
  const bad = ['changelog.json', 'fares.json', 'routes.json']
    .filter(f => BAD.test(fs.readFileSync(path.join(PUB, 'data', f), 'utf8')));
  assert.deepStrictEqual(bad, []);
});
