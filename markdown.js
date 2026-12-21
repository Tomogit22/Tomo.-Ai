'use strict';
/** Kichik va xavfsiz Markdown ko'rsatgich: avval HTML belgilari "escape" qilinadi. */
(function () {
  const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

  const KW = new Set('abstract and as async await break case catch class const continue def default del do elif else enum except export extends false final finally fn for from func function if implements import in interface is lambda let match new nil none not null of or package pass private protected public pub raise return self static struct super switch this throw true try type typeof use var void while with yield int float string bool boolean char double long select insert update delete where join table create'.split(' '));
  function highlight(code) {
    const re = /(\/\/[^\n]*|#[^\n]*|--[^\n]*|\/\*[\s\S]*?\*\/|<!--[\s\S]*?-->)|("(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\])*`)|(\b\d+(?:\.\d+)?\b)|([A-Za-z_]\w*)/g;
    let out = '', last = 0, m;
    while ((m = re.exec(code))) {
      out += esc(code.slice(last, m.index));
      if (m[1]) out += '<span class="tk-c">' + esc(m[1]) + '</span>';
      else if (m[2]) out += '<span class="tk-s">' + esc(m[2]) + '</span>';
      else if (m[3]) out += '<span class="tk-n">' + esc(m[3]) + '</span>';
      else out += KW.has(m[4].toLowerCase()) ? '<span class="tk-k">' + esc(m[4]) + '</span>' : esc(m[4]);
      last = re.lastIndex;
    }
    return out + esc(code.slice(last));
  }

  function inline(s) {
    const codes = [];
    s = s.replace(/`([^`\n]+)`/g, (_, c) => { codes.push(c); return '\u0000' + (codes.length - 1) + '\u0000'; });
    s = esc(s);
    s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, (_, t, u) => '<a href="' + u + '" target="_blank" rel="noopener noreferrer">' + t + '</a>');
    s = s.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>').replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>');
    s = s.replace(/~~([^~\n]+)~~/g, '<del>$1</del>');
    return s.replace(/\u0000(\d+)\u0000/g, (_, i) => '<code class="in">' + esc(codes[+i]) + '</code>');
  }

  function render(src, copyLabel) {
    const blocks = [];
    // 1) kod bloklari (yopilmagan bo'lsa ham ko'rsatiladi — oqim vaqtida)
    src = String(src).replace(/```([\w+#.-]*)[^\n]*\n([\s\S]*?)(```|$)/g, (_, lang, code) => {
      code = code.replace(/\n$/, '');
      blocks.push('<div class="codeblock"><div class="codehead"><span>' + esc(lang || 'code') + '</span><button type="button" data-copy-code>' + esc(copyLabel || 'Copy') + '</button></div><pre><code>' + highlight(code) + '</code></pre></div>');
      return '\n\u0001' + (blocks.length - 1) + '\u0001\n';
    });
    const lines = src.split('\n');
    let html = '', i = 0;
    const isTable = (a, b) => a && b && a.includes('|') && /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(b);
    while (i < lines.length) {
      const ln = lines[i];
      let m;
      if (!ln.trim()) { i++; continue; }
      if ((m = ln.match(/^\u0001(\d+)\u0001$/))) { html += blocks[+m[1]]; i++; continue; }
      if ((m = ln.match(/^(#{1,4})\s+(.*)$/))) { html += '<h' + m[1].length + '>' + inline(m[2]) + '</h' + m[1].length + '>'; i++; continue; }
      if (/^\s*([-*_])\s*\1\s*\1[\s\-*_]*$/.test(ln)) { html += '<hr>'; i++; continue; }
      if (isTable(ln, lines[i + 1])) {
        const cells = r => r.trim().replace(/^\||\|$/g, '').split('|').map(c => inline(c.trim()));
        let t = '<div class="tw"><table><thead><tr>' + cells(ln).map(c => '<th>' + c + '</th>').join('') + '</tr></thead><tbody>';
        i += 2;
        while (i < lines.length && lines[i].includes('|') && lines[i].trim()) { t += '<tr>' + cells(lines[i]).map(c => '<td>' + c + '</td>').join('') + '</tr>'; i++; }
        html += t + '</tbody></table></div>'; continue;
      }
      if (/^\s*>/.test(ln)) {
        let q = [];
        while (i < lines.length && /^\s*>/.test(lines[i])) { q.push(lines[i].replace(/^\s*>\s?/, '')); i++; }
        html += '<blockquote>' + inline(q.join(' ')) + '</blockquote>'; continue;
      }
      if (/^\s*([-*+]|\d+[.)])\s+/.test(ln)) {
        const ordered = /^\s*\d/.test(ln);
        let items = [];
        while (i < lines.length && /^\s*([-*+]|\d+[.)])\s+/.test(lines[i])) { items.push('<li>' + inline(lines[i].replace(/^\s*([-*+]|\d+[.)])\s+/, '')) + '</li>'); i++; }
        html += (ordered ? '<ol>' : '<ul>') + items.join('') + (ordered ? '</ol>' : '</ul>'); continue;
      }
      let p = [];
      while (i < lines.length && lines[i].trim() && !/^(#{1,4}\s|\s*>|\s*([-*+]|\d+[.)])\s+|\u0001)/.test(lines[i]) && !isTable(lines[i], lines[i + 1])) { p.push(lines[i]); i++; }
      if (!p.length) { p.push(lines[i]); i++; }
      html += '<p>' + p.map(inline).join('<br>') + '</p>';
    }
    return html;
  }
  window.TomoMD = { render, esc };
})();
