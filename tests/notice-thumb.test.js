const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const sandbox = {};
vm.createContext(sandbox);
vm.runInContext(fs.readFileSync(path.join(__dirname, '../templates/assets/soop.js'), 'utf8'), sandbox);
const thumb = url => vm.runInContext(`noticeThumbUrl(${JSON.stringify(url)})`, sandbox);

test('공지 카드 사진은 줄인 그림을 쓰고, 게시판 사진이 아니면 원래 주소를 둔다', () => {
    assert.equal(
        thumb('https://stimg.sooplive.com/NORMAL_BBS/8/29694708/46751798543418074.png'),
        'https://staruniv-badges.vercel.app/thumb/NORMAL_BBS/8/29694708/46751798543418074.png'
    );
    for (const url of ['https://stimg.sooplive.com/LOGO/a/b.webp', 'https://example.com/NORMAL_BBS/1/2/3.png'])
        assert.equal(thumb(url), url);
});

test('줄인 그림을 못 받으면 원본을, 원본도 못 받으면 사진을 뺀다', () => {
    const fallback = vm.runInContext('noticeThumbFallback', sandbox);
    let removed = 0;
    const img = { src: 'https://staruniv-badges.vercel.app/thumb/x', remove: () => removed++ };
    fallback(img, 'https://stimg.sooplive.com/x');
    assert.equal(img.src, 'https://stimg.sooplive.com/x');
    fallback(img, 'https://stimg.sooplive.com/x');
    assert.equal(removed, 1);
});
