// 움짤변환기 변환이 프레임을 빠뜨리거나 겹치지 않는지 본다. 고정 영상(tests/fixtures/frames-*.webm)과
// 움짤(frames-uneven.gif)은 프레임마다 번호를 8칸 흑백 막대(왼쪽이 1의 자리)로 그린 128×32다. 결과 GIF·WebP를 풀어 막대를 읽는다.
// still-bg.webm은 가만있는 무늬 배경 위로 네모가 움직이는 96×64다(WebP 배경이 일렁이지 않는지 본다).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { chromium } = require('playwright-core');

// 시험마다 브라우저를 따로 띄워 서로 영향이 없다. 모아 두었다가 맨 끝에서 셋씩 나란히 돌린다
const cases = [];
const check = (...args) => cases.push(args);

const ROOT = path.join(__dirname, '..', '..');
const FILES = {
    '/webp-maker.html': ['templates/standalone/webp-maker.html', 'text/html'],
    '/webp-maker.js': ['templates/assets/webp-maker.js', 'text/javascript'],
    '/gifenc.js': ['templates/assets/gifenc.js', 'text/javascript'],
    '/gifski-worker.js': ['templates/assets/gifski-worker.js', 'text/javascript'],
    '/gifski.wasm': ['templates/assets/gifski.wasm', 'application/wasm'],
};

// 바깥 요청은 막는다(글꼴 등, 변환과 무관). noGifski면 gifski.wasm도 막아 GIF를 기본 방식으로 만들게 한다
const onlyLocal = (page, base, noGifski = false) =>
    page.route('**/*', route => {
        const url = route.request().url();
        return url.startsWith(base) && !(noGifski && url.endsWith('/gifski.wasm')) ? route.continue() : route.abort();
    });

function serve() {
    const server = http.createServer((req, res) => {
        const hit = FILES[new URL(req.url, 'http://x').pathname];
        if (!hit) {
            res.writeHead(404);
            return res.end();
        }
        res.writeHead(200, { 'content-type': hit[1] });
        fs.createReadStream(path.join(ROOT, hit[0])).pipe(res);
    });
    return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server)));
}

// 저장 형식(gif·webp)을 고른다(저장 패널이 닫혀 있어도 되게 숨긴 select를 바꾼다)
const pickFormat = (page, format) =>
    page.evaluate(format => {
        const el = document.getElementById('format');
        el.value = format;
        el.dispatchEvent(new Event('change', { bubbles: true }));
    }, format);

// file을 열고 setup(page)으로 설정을 바꾼 뒤 변환한다. 결과(기본 GIF)의 프레임마다 [원본 프레임 번호, 표시 시간(ms)]
async function convertFile(page, base, file, setup) {
    await page.goto(`${base}/webp-maker.html`);
    await page.setInputFiles('#file', path.join(ROOT, 'tests/fixtures', file));
    await page.waitForFunction(() => !document.getElementById('convert').disabled, null, { timeout: 20000 });
    if (setup) await setup(page);
    await page.click('#convert');
    await page.waitForFunction(() => document.getElementById('resultImg').src.startsWith('blob:'), null, {
        timeout: 60000,
    });
    return page.evaluate(async () => {
        const blob = await (await fetch(document.getElementById('resultImg').src)).blob();
        const decoder = new ImageDecoder({ data: await blob.arrayBuffer(), type: blob.type });
        await decoder.tracks.ready;
        const out = [];
        for (let i = 0; i < decoder.tracks.selectedTrack.frameCount; i++) {
            const { image } = await decoder.decode({ frameIndex: i });
            const canvas = new OffscreenCanvas(image.displayWidth, image.displayHeight);
            const ctx = canvas.getContext('2d');
            ctx.drawImage(image, 0, 0);
            const w = canvas.width / 8;
            let n = 0;
            for (let b = 0; b < 8; b++) {
                if (ctx.getImageData(Math.floor(b * w + w / 2), canvas.height >> 1, 1, 1).data[0] > 128) n |= 1 << b;
            }
            out.push([n, Math.round(image.duration / 1000)]);
            image.close();
        }
        return out;
    });
}

// 영상을 fps로 0~end초 무손실 WebP(또는 GIF)로 변환한다. busy면 변환 내내 화면 스레드를 붙잡아 재생 중 프레임을
// 놓치게 한다(놓친 프레임은 위치를 옮겨 다시 뽑아야 한다). size([가로, 세로])를 주면 그 크기로 늘린다(자르지 않음).
function convertVideo(page, base, video, fps, end, busy = false, format = 'webp', size = null) {
    return convertFile(page, base, video, page =>
        page.evaluate(
            ([fps, end, busy, format, size]) => {
                const set = (id, v) => {
                    const el = document.getElementById(id);
                    el.value = v;
                    el.dispatchEvent(new Event('input', { bubbles: true }));
                    el.dispatchEvent(new Event('change', { bubbles: true }));
                };
                set('format', format);
                set('fps', fps);
                set('start', 0);
                set('end', end);
                if (size) {
                    set('sizeMode', 'custom');
                    set('cw', size[0]);
                    set('ch', size[1]);
                    set('fit', 'stretch');
                }
                if (format === 'webp' && !document.getElementById('lossless').checked)
                    document.getElementById('lossless').click();
                if (busy)
                    setInterval(() => {
                        const until = performance.now() + 45;
                        while (performance.now() < until);
                    }, 50);
            },
            [fps, end, busy, format, size]
        )
    );
}

// 출력 프레임 하나하나가 몇 번 영상 프레임인지 펼친다(같은 프레임이 이어지면 한 장으로 합쳐져 길이가 늘어난다)
function unroll(frames, fps) {
    return frames.flatMap(([n, ms]) => Array(Math.round(ms / (1000 / fps))).fill(n));
}

const range = (n, step = 1) => Array.from({ length: n }, (_, i) => i * step);
// 원본 프레임 보존 시험은 변환을 여러 번 해 오래 걸린다. 나눠서 동시에 돌린다
const checkFrames = (name, run) =>
    check(`움짤 변환은 원본 프레임을 빠뜨리거나 겹치지 않는다: ${name}`, { timeout: 240000 }, async () => {
        const browser = await chromium.launch(
            process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: 'chrome' }
        );
        const server = await serve();
        const base = `http://127.0.0.1:${server.address().port}`;
        try {
            const page = await (await browser.newContext()).newPage();
            await onlyLocal(page, base);
            await run(page, base, browser);
        } finally {
            server.closeAllConnections();
            await new Promise(resolve => server.close(resolve));
            await browser.close();
        }
    });

checkFrames('WebP', async (page, base) => {
    // 같은 fps: 경계에서 뽑으면 3장마다 한 장이 빠졌다(0 1 1 3 4 4 …)
    assert.deepEqual(unroll(await convertVideo(page, base, 'frames-30fps.webm', 30, 2), 30), range(60));
    // 절반 fps: 짝수 프레임만 고르게
    assert.deepEqual(unroll(await convertVideo(page, base, 'frames-60fps.webm', 30, 1), 30), range(30, 2));
    assert.deepEqual(unroll(await convertVideo(page, base, 'frames-30fps.webm', 15, 2), 15), range(30, 2));
    // 두 배 fps: 모든 프레임이 정확히 두 번씩
    const doubled = range(60).flatMap(n => [n, n]);
    assert.deepEqual(unroll(await convertVideo(page, base, 'frames-30fps.webm', 60, 2), 60), doubled);
    // 재생하며 뽑다가 프레임을 놓쳐도 결과는 같다
    assert.deepEqual(unroll(await convertVideo(page, base, 'frames-60fps.webm', 60, 1, true), 60), range(60));
});

checkFrames('GIF', async (page, base, browser) => {
    // 놓쳐도 빠지거나 뒤섞이지 않는다
    assert.deepEqual(unroll(await convertVideo(page, base, 'frames-30fps.webm', 30, 2, false, 'gif'), 30), range(60));
    assert.deepEqual(unroll(await convertVideo(page, base, 'frames-30fps.webm', 30, 2, true, 'gif'), 30), range(60));
    // GIF는 장면을 순서대로 한 장씩 gifski에 넘겨 한 흐름으로 줄인다(놓치면 그 장면만 옮겨 뽑는다). gifski 없이
    // 기본 방식으로 만들어도 같다
    const plain = await (await browser.newContext()).newPage();
    await onlyLocal(plain, base, true);
    assert.deepEqual(unroll(await convertVideo(plain, base, 'frames-30fps.webm', 30, 2, true, 'gif'), 30), range(60));
    // 움짤은 fps로 다시 뽑지 않고 원본 프레임·간격 그대로(전에는 30fps로 뽑아 빠른 프레임이 빠지고 간격이 틀어졌다).
    // 기본 GIF와 WebP 모두
    const kept = [20, 70, 40, 100, 30, 60, 20, 20, 90, 50, 40, 80].map((ms, i) => [i, ms]);
    assert.deepEqual(await convertFile(page, base, 'frames-uneven.gif'), kept);
    assert.deepEqual(await convertFile(page, base, 'frames-uneven.gif', page => pickFormat(page, 'webp')), kept);
});

checkFrames('큰 GIF(2048×1024)', async (page, base) => {
    assert.deepEqual(
        unroll(await convertVideo(page, base, 'frames-30fps.webm', 30, 2, true, 'gif', [2048, 1024]), 30),
        range(60)
    );
});

const FRAMES_GIF = path.join(ROOT, 'tests/fixtures', 'frames-uneven.gif');
// 투명: 여백 투명(여백 넣기)·투명색(고른 색 지우기)은 GIF와 WebP 손실 압축에서도 투명하게 저장되고, 나머지는 그대로 남는다.
// 고정 움짤은 흰 막대(번호 비트 1)와 검은 막대로 된 128×32라, 5번 프레임은 0·2번 막대가 흰색이다.
check('여백 투명·투명색은 GIF와 WebP 손실 압축에서도 투명하게 저장된다', { timeout: 120000 }, async () => {
    const browser = await chromium.launch(
        process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: 'chrome' }
    );
    const server = await serve();
    const base = `http://127.0.0.1:${server.address().port}`;
    // format으로 설정을 바꾸고 변환한 뒤, 5번 프레임에서 [x, y] 점들의 알파를 읽는다
    const alphaAt = async (page, format, setup, points, file = FRAMES_GIF) => {
        await page.goto(`${base}/webp-maker.html`);
        await page.setInputFiles('#file', file);
        await page.waitForFunction(() => !document.getElementById('convert').disabled, null, { timeout: 20000 });
        await pickFormat(page, format);
        await page.evaluate(setup);
        await page.click('#convert');
        await page.waitForFunction(() => document.getElementById('resultImg').src.startsWith('blob:'), null, {
            timeout: 60000,
        });
        return page.evaluate(async points => {
            const blob = await (await fetch(document.getElementById('resultImg').src)).blob();
            const decoder = new ImageDecoder({ data: await blob.arrayBuffer(), type: blob.type });
            await decoder.tracks.ready;
            const { image } = await decoder.decode({ frameIndex: 5 });
            const canvas = new OffscreenCanvas(image.displayWidth, image.displayHeight);
            const ctx = canvas.getContext('2d');
            ctx.drawImage(image, 0, 0);
            image.close();
            return points.map(([x, y]) => ctx.getImageData(x, y, 1, 1).data[3]);
        }, points);
    };
    try {
        const page = await (await browser.newContext()).newPage();
        await onlyLocal(page, base);
        for (const format of ['gif', 'webp']) {
            // 투명색: 흰 막대(0·2번)는 투명, 검은 막대(1·3번)는 그대로
            const keyed = await alphaAt(
                page,
                format,
                () => {
                    document.getElementById('keyColor').value = '#ffffff';
                    document.getElementById('keyOn').checked = true;
                },
                [
                    [8, 16],
                    [40, 16],
                    [24, 16],
                    [56, 16],
                ]
            );
            assert.ok(keyed[0] < 16 && keyed[1] < 16, `${format} 흰 막대가 투명하지 않음: ${keyed}`);
            assert.ok(keyed[2] > 240 && keyed[3] > 240, `${format} 검은 막대가 지워짐: ${keyed}`);
            // 투명한 원본: 방금 만든 투명 움짤을 아무 설정 없이 다시 넣어도 투명한 곳이 그대로다
            const made = await page.evaluate(async () => {
                const blob = await (await fetch(document.getElementById('resultImg').src)).blob();
                return { type: blob.type, bytes: [...new Uint8Array(await blob.arrayBuffer())] };
            });
            const again = await alphaAt(
                page,
                format,
                () => {},
                [
                    [8, 16],
                    [40, 16],
                    [24, 16],
                    [56, 16],
                ],
                { name: `clear.${format}`, mimeType: made.type, buffer: Buffer.from(made.bytes) }
            );
            assert.ok(again[0] < 16 && again[1] < 16, `${format} 원본의 투명이 채워짐: ${again}`);
            assert.ok(again[2] > 240 && again[3] > 240, `${format} 원본 그림이 투명해짐: ${again}`);
            // 여백 투명: 128×128에 여백 넣기 → 위아래 여백은 투명, 그림은 불투명
            const margin = await alphaAt(
                page,
                format,
                () => {
                    const set = (id, v) => {
                        const el = document.getElementById(id);
                        el.value = v;
                        el.dispatchEvent(new Event('input', { bubbles: true }));
                        el.dispatchEvent(new Event('change', { bubbles: true }));
                    };
                    set('sizeMode', 'custom');
                    set('cw', 128);
                    set('ch', 128);
                    set('fit', 'contain');
                    document.getElementById('bgClear').checked = true;
                },
                [
                    [64, 4],
                    [64, 124],
                    [24, 64],
                ]
            );
            assert.ok(margin[0] < 16 && margin[1] < 16, `${format} 여백이 투명하지 않음: ${margin}`);
            assert.ok(margin[2] > 240, `${format} 그림이 투명해짐: ${margin}`);
        }
    } finally {
        server.closeAllConnections();
        await new Promise(resolve => server.close(resolve));
        await browser.close();
    }
});

// 선명하게: 작게 줄인 그림의 경계(흰 막대↔검은 막대)에 걸친 회색이 줄어 더 또렷해진다
check('선명하게는 줄인 그림의 경계를 또렷하게 한다', { timeout: 120000 }, async () => {
    const browser = await chromium.launch(
        process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: 'chrome' }
    );
    const server = await serve();
    const base = `http://127.0.0.1:${server.address().port}`;
    const edges = async (page, sharp) => {
        await page.goto(`${base}/webp-maker.html`);
        await page.setInputFiles('#file', path.join(ROOT, 'tests/fixtures', 'frames-uneven.gif'));
        await page.waitForFunction(() => !document.getElementById('convert').disabled, null, { timeout: 20000 });
        await page.evaluate(sharp => {
            const set = (id, v) => {
                const el = document.getElementById(id);
                el.value = v;
                el.dispatchEvent(new Event('input', { bubbles: true }));
                el.dispatchEvent(new Event('change', { bubbles: true }));
            };
            set('sizeMode', 'custom');
            set('cw', 45);
            set('ch', 11);
            set('fit', 'stretch');
            document.getElementById('sharp').checked = sharp;
            set('format', 'webp');
            if (!document.getElementById('lossless').checked) document.getElementById('lossless').click();
        }, sharp);
        await page.click('#convert');
        await page.waitForFunction(() => document.getElementById('resultImg').src.startsWith('blob:'), null, {
            timeout: 60000,
        });
        return page.evaluate(async () => {
            const blob = await (await fetch(document.getElementById('resultImg').src)).blob();
            const decoder = new ImageDecoder({ data: await blob.arrayBuffer(), type: blob.type });
            await decoder.tracks.ready;
            const { image } = await decoder.decode({ frameIndex: 5 });
            const canvas = new OffscreenCanvas(image.displayWidth, image.displayHeight);
            const ctx = canvas.getContext('2d');
            ctx.drawImage(image, 0, 0);
            image.close();
            const row = ctx.getImageData(0, canvas.height >> 1, canvas.width, 1).data;
            // 경계에 걸친 회색 점의 진하기(검정·흰색에서 먼 정도)를 더한다. 또렷할수록 작다
            let blur = 0;
            for (let x = 0; x < row.length; x += 4) blur += Math.min(row[x], 255 - row[x]);
            return blur;
        });
    };
    try {
        const page = await (await browser.newContext()).newPage();
        await onlyLocal(page, base);
        const plain = await edges(page, false);
        const sharp = await edges(page, true);
        assert.ok(plain > 0 && sharp < plain * 0.8, `선명하게 효과 없음: ${plain} → ${sharp}`);
    } finally {
        server.closeAllConnections();
        await new Promise(resolve => server.close(resolve));
        await browser.close();
    }
});

// 200×200처럼 크게 줄일 때: 바로 줄인 결과가 400×400으로 뽑았다 다시 200×200으로 줄인 것만큼 또렷해야 한다.
// 어중간한 비율 축소를 마지막(작은 크기)에 하면 흐려졌다(1080→540→270→200).
check('작게 줄여도 두 번에 나눠 줄인 것만큼 또렷하다', { timeout: 120000 }, async () => {
    const browser = await chromium.launch(
        process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: 'chrome' }
    );
    const server = await serve();
    const base = `http://127.0.0.1:${server.address().port}`;
    // file(이름·형식·바이트)을 열어 size 칸으로 무손실 변환 → [결과 바이트, 선명도(라플라시안 분산)]
    const convert = async (page, size, file) => {
        await page.goto(`${base}/webp-maker.html`);
        await page.setInputFiles('#file', file);
        await page.waitForFunction(() => !document.getElementById('convert').disabled, null, { timeout: 20000 });
        await page.click(`[data-for="sizeMode"] [data-v="${size}"]`);
        await pickFormat(page, 'webp');
        await page.evaluate(() => {
            if (!document.getElementById('lossless').checked) document.getElementById('lossless').click();
        });
        await page.click('#convert');
        await page.waitForFunction(() => document.getElementById('resultImg').src.startsWith('blob:'), null, {
            timeout: 60000,
        });
        return page.evaluate(async () => {
            const out = new Uint8Array(await (await fetch(document.getElementById('resultImg').src)).arrayBuffer());
            const bmp = await createImageBitmap(new Blob([out], { type: 'image/webp' }));
            const c = new OffscreenCanvas(bmp.width, bmp.height);
            const x = c.getContext('2d');
            x.drawImage(bmp, 0, 0);
            const d = x.getImageData(0, 0, c.width, c.height).data;
            const g = (px, py) => d[(py * c.width + px) * 4 + 1];
            let n = 0,
                s1 = 0,
                s2 = 0;
            for (let py = 1; py < c.height - 1; py++)
                for (let px = 1; px < c.width - 1; px++) {
                    const v = 4 * g(px, py) - g(px - 1, py) - g(px + 1, py) - g(px, py - 1) - g(px, py + 1);
                    n++;
                    s1 += v;
                    s2 += v * v;
                }
            return [Array.from(out), s2 / n - (s1 / n) ** 2];
        });
    };
    try {
        const page = await (await browser.newContext()).newPage();
        await onlyLocal(page, base);
        // 가는 사선 줄무늬 1080×1080 PNG
        await page.goto(`${base}/webp-maker.html`);
        const png = await page.evaluate(async () => {
            const c = new OffscreenCanvas(1080, 1080);
            const x = c.getContext('2d');
            x.fillStyle = '#123';
            x.fillRect(0, 0, 1080, 1080);
            x.strokeStyle = '#fc0';
            x.lineWidth = 5;
            for (let i = -1080; i < 1080; i += 23) {
                x.beginPath();
                x.moveTo(i, 0);
                x.lineTo(i + 700, 1080);
                x.stroke();
            }
            return Array.from(new Uint8Array(await (await c.convertToBlob({ type: 'image/png' })).arrayBuffer()));
        });
        const src = { name: 'stripes.png', mimeType: 'image/png', buffer: Buffer.from(png) };
        const [, direct] = await convert(page, '200', src);
        const [mid] = await convert(page, '400', src);
        const [, twoStep] = await convert(page, '200', {
            name: 'mid.webp',
            mimeType: 'image/webp',
            buffer: Buffer.from(mid),
        });
        assert.ok(direct >= twoStep * 0.95, `바로 줄인 쪽이 흐림: ${direct.toFixed(0)} < ${twoStep.toFixed(0)}`);
    } finally {
        server.closeAllConnections();
        await new Promise(resolve => server.close(resolve));
        await browser.close();
    }
});

// 부드러운 그러데이션을 256색으로 그냥 줄이면 색 띠가 생긴다. gifski도 기본 방식도 디더링해서 흐리게 보면 원본과 가깝다
check('GIF 그러데이션은 색 띠 없이 저장된다', { timeout: 120000 }, async () => {
    const browser = await chromium.launch(
        process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: 'chrome' }
    );
    const server = await serve();
    const base = `http://127.0.0.1:${server.address().port}`;
    try {
        const page = await (await browser.newContext()).newPage();
        await onlyLocal(page, base);
        await page.goto(`${base}/webp-maker.html`);
        const png = await page.evaluate(async () => {
            const c = new OffscreenCanvas(320, 180);
            const x = c.getContext('2d');
            const g = x.createLinearGradient(0, 0, 320, 180);
            g.addColorStop(0, '#1a2a6c');
            g.addColorStop(0.5, '#b21f1f');
            g.addColorStop(1, '#fdbb2d');
            x.fillStyle = g;
            x.fillRect(0, 0, 320, 180);
            const r = x.createRadialGradient(200, 80, 5, 200, 80, 90);
            r.addColorStop(0, 'rgba(255,255,255,.95)');
            r.addColorStop(1, 'rgba(120,200,255,0)');
            x.fillStyle = r;
            x.fillRect(0, 0, 320, 180);
            return Array.from(new Uint8Array(await (await c.convertToBlob({ type: 'image/png' })).arrayBuffer()));
        });
        const src = { name: 'gradient.png', mimeType: 'image/png', buffer: Buffer.from(png) };
        // GIF로 만든 뒤(noGifski면 기본 방식), 3×3으로 흐리게 한 원본과의 평균 제곱 오차
        const blurError = async noGifski => {
            const page = await (await browser.newContext()).newPage();
            await onlyLocal(page, base, noGifski);
            await page.goto(`${base}/webp-maker.html`);
            await page.setInputFiles('#file', src);
            await page.waitForFunction(() => !document.getElementById('convert').disabled, null, { timeout: 20000 });
            await page.click('#convert');
            await page.waitForFunction(() => document.getElementById('resultImg').src.startsWith('blob:'), null, {
                timeout: 60000,
            });
            return page.evaluate(async png => {
                const blob = await (await fetch(document.getElementById('resultImg').src)).blob();
                const pixels = async b => {
                    const bmp = await createImageBitmap(b);
                    const c = new OffscreenCanvas(bmp.width, bmp.height);
                    const x = c.getContext('2d');
                    x.drawImage(bmp, 0, 0);
                    return x.getImageData(0, 0, c.width, c.height);
                };
                const out = await pixels(blob);
                const orig = await pixels(new Blob([new Uint8Array(png)], { type: 'image/png' }));
                const { width: w, height: h } = out;
                const blur = (d, x, y, k) => {
                    let t = 0;
                    for (let dy = -1; dy <= 1; dy++)
                        for (let dx = -1; dx <= 1; dx++) t += d[((y + dy) * w + x + dx) * 4 + k];
                    return t / 9;
                };
                let sum = 0,
                    n = 0;
                for (let y = 1; y < h - 1; y++)
                    for (let x = 1; x < w - 1; x++)
                        for (let k = 0; k < 3; k++) {
                            sum += (blur(out.data, x, y, k) - blur(orig.data, x, y, k)) ** 2;
                            n++;
                        }
                return sum / n;
            }, png);
        };
        const gifski = await blurError(false);
        const plain = await blurError(true);
        assert.ok(gifski < 0.8 && plain < 0.8, `색 띠가 남음: gifski ${gifski}, 기본 방식 ${plain}`);
    } finally {
        server.closeAllConnections();
        await new Promise(resolve => server.close(resolve));
        await browser.close();
    }
});

// GIF 장면들의 [x, y, 너비, 높이](이미지 설명자)
function gifRects(buf) {
    const table = flags => (flags & 0x80 ? 3 << ((flags & 7) + 1) : 0);
    const rects = [];
    let o = 13 + table(buf[10]);
    const skipBlocks = () => {
        while (buf[o]) o += buf[o] + 1;
        o++;
    };
    while (buf[o] !== 0x3b) {
        if (buf[o] === 0x21) {
            o += 2;
            skipBlocks();
        } else if (buf[o] === 0x2c) {
            const u16 = k => buf[o + k] | (buf[o + k + 1] << 8);
            rects.push([u16(1), u16(3), u16(5), u16(7)]);
            o += 10 + table(buf[o + 9]) + 1;
            skipBlocks();
        } else throw new Error(`GIF 블록을 읽지 못함: ${o}`);
    }
    return rects;
}

// GIF 기본 방식은 앞 장면 위에 바뀐 곳만 잘라 덧그린다. 고정 영상은 번호의 낮은 자리 막대만 자주 바뀌어 대부분 장면이 좁다
check('GIF 기본 방식은 앞 장면에서 바뀐 곳만 다시 저장한다', { timeout: 120000 }, async () => {
    const browser = await chromium.launch(
        process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: 'chrome' }
    );
    const server = await serve();
    const base = `http://127.0.0.1:${server.address().port}`;
    try {
        const page = await (await browser.newContext()).newPage();
        await onlyLocal(page, base, true);
        await convertVideo(page, base, 'frames-30fps.webm', 30, 2, false, 'gif');
        const bytes = await page.evaluate(async () => {
            const blob = await (await fetch(document.getElementById('resultImg').src)).blob();
            return Array.from(new Uint8Array(await blob.arrayBuffer()));
        });
        const rects = gifRects(Uint8Array.from(bytes));
        assert.equal(rects.length, 60);
        assert.deepEqual(rects[0], [0, 0, 128, 32]);
        const area = rects.slice(1).reduce((sum, [, , w, h]) => sum + w * h, 0);
        assert.ok(area < 59 * 128 * 32 * 0.4, `바뀐 곳만 저장하지 않음: ${JSON.stringify(rects.slice(0, 8))}`);
    } finally {
        server.closeAllConnections();
        await new Promise(resolve => server.close(resolve));
        await browser.close();
    }
});

// GIF 묶음을 이을 때 반복 블록을 새로 쓴다: 무한(0)·1번(블록 없음)·3번(처음 뒤 2번 더)
check('GIF 반복 횟수를 지킨다', { timeout: 120000 }, async () => {
    const browser = await chromium.launch(
        process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: 'chrome' }
    );
    const server = await serve();
    const base = `http://127.0.0.1:${server.address().port}`;
    try {
        const page = await (await browser.newContext()).newPage();
        await onlyLocal(page, base);
        for (const [loop, want] of [
            ['0', 0],
            ['1', null],
            ['3', 2],
        ]) {
            await convertFile(page, base, 'frames-uneven.gif', page =>
                page.evaluate(loop => {
                    const el = document.getElementById('loop');
                    el.value = loop;
                    el.dispatchEvent(new Event('change', { bubbles: true }));
                }, loop)
            );
            const bytes = Buffer.from(
                await page.evaluate(async () => {
                    const blob = await (await fetch(document.getElementById('resultImg').src)).blob();
                    return Array.from(new Uint8Array(await blob.arrayBuffer()));
                })
            );
            const at = bytes.indexOf('NETSCAPE2.0');
            assert.equal(at < 0 ? null : bytes.readUInt16LE(at + 13), want, `반복 ${loop}`);
        }
    } finally {
        server.closeAllConnections();
        await new Promise(resolve => server.close(resolve));
        await browser.close();
    }
});

// still-bg.webm(96×64): 아래 절반은 거친 무늬가 그대로 있고 위에서 빨간 네모만 움직인다. WebP 손실 압축은 바뀐 곳만
// 다시 압축해서, 가만있는 배경이 장면마다 압축 잡음으로 일렁이지 않아야 한다
check('WebP 손실 압축은 가만있는 배경을 장면마다 다시 그리지 않는다', { timeout: 120000 }, async () => {
    const browser = await chromium.launch(
        process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: 'chrome' }
    );
    const server = await serve();
    const base = `http://127.0.0.1:${server.address().port}`;
    try {
        const page = await (await browser.newContext()).newPage();
        await onlyLocal(page, base);
        await page.goto(`${base}/webp-maker.html`);
        await page.setInputFiles('#file', path.join(ROOT, 'tests/fixtures', 'still-bg.webm'));
        await page.waitForFunction(() => !document.getElementById('convert').disabled, null, { timeout: 20000 });
        await pickFormat(page, 'webp');
        await page.evaluate(() => {
            const set = (id, v) => {
                const el = document.getElementById(id);
                el.value = v;
                el.dispatchEvent(new Event('input', { bubbles: true }));
                el.dispatchEvent(new Event('change', { bubbles: true }));
            };
            set('quality', 80);
            set('fps', 15);
        });
        await page.click('#convert');
        await page.waitForFunction(() => document.getElementById('resultImg').src.startsWith('blob:'), null, {
            timeout: 60000,
        });
        const got = await page.evaluate(async () => {
            const blob = await (await fetch(document.getElementById('resultImg').src)).blob();
            const decoder = new ImageDecoder({ data: await blob.arrayBuffer(), type: blob.type });
            await decoder.tracks.ready;
            const n = decoder.tracks.selectedTrack.frameCount;
            let first = null,
                bottom = 0,
                top = 0;
            for (let i = 0; i < n; i++) {
                const { image } = await decoder.decode({ frameIndex: i });
                const canvas = new OffscreenCanvas(image.displayWidth, image.displayHeight);
                const ctx = canvas.getContext('2d');
                ctx.drawImage(image, 0, 0);
                image.close();
                const px = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
                if (!first) first = px;
                const half = (canvas.width * canvas.height * 4) / 2;
                for (let k = 0; k < px.length; k++) {
                    const d = Math.abs(px[k] - first[k]);
                    if (k >= half + canvas.width * 4 * 4) bottom = Math.max(bottom, d);
                    else if (k < half) top = Math.max(top, d);
                }
            }
            return { n, bottom, top };
        });
        assert.ok(got.n >= 10, `장면 ${got.n}개`);
        assert.ok(got.top > 100, '위쪽 네모는 움직인다');
        assert.equal(got.bottom, 0, '아래쪽 배경은 첫 장면 그대로');
    } finally {
        server.closeAllConnections();
        await new Promise(resolve => server.close(resolve));
        await browser.close();
    }
});

// still-bg.webm의 네모가 지나간 자리(x 28~55, y 2~21: 첫 장면과 끝 장면 원본이 같다)는 다시 그려질 때 첫 장면과
// 같은 색이어야 한다. 다르면 처음으로 돌아갈 때마다 그 자리가 번쩍인다(전에는 82%가 달랐다). 거친 무늬라 몇 점은
// 가까운 색이 없어 다를 수 있다
check('GIF는 처음으로 돌아갈 때 지나간 자리가 번쩍이지 않는다', { timeout: 120000 }, async () => {
    const browser = await chromium.launch(
        process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: 'chrome' }
    );
    const server = await serve();
    const base = `http://127.0.0.1:${server.address().port}`;
    try {
        const page = await (await browser.newContext()).newPage();
        await onlyLocal(page, base);
        await page.goto(`${base}/webp-maker.html`);
        await page.setInputFiles('#file', path.join(ROOT, 'tests/fixtures', 'still-bg.webm'));
        await page.waitForFunction(() => !document.getElementById('convert').disabled, null, { timeout: 20000 });
        await pickFormat(page, 'gif');
        await page.click('#convert');
        await page.waitForFunction(() => document.getElementById('resultImg').src.startsWith('blob:'), null, {
            timeout: 60000,
        });
        const got = await page.evaluate(async () => {
            const blob = await (await fetch(document.getElementById('resultImg').src)).blob();
            const decoder = new ImageDecoder({ data: await blob.arrayBuffer(), type: blob.type });
            await decoder.tracks.ready;
            const n = decoder.tracks.selectedTrack.frameCount;
            const read = async i => {
                const { image } = await decoder.decode({ frameIndex: i });
                const canvas = new OffscreenCanvas(image.displayWidth, image.displayHeight);
                const ctx = canvas.getContext('2d');
                ctx.drawImage(image, 0, 0);
                image.close();
                return ctx.getImageData(28, 2, 28, 20).data;
            };
            const first = await read(0),
                last = await read(n - 1);
            let differ = 0;
            for (let k = 0; k < first.length; k += 4) {
                const d = Math.max(...[0, 1, 2].map(c => Math.abs(first[k + c] - last[k + c])));
                if (d > 4) differ++;
            }
            return { n, share: differ / (first.length / 4) };
        });
        assert.ok(got.n >= 10, `장면 ${got.n}개`);
        assert.ok(got.share <= 0.02, `지나간 자리에서 첫 장면과 끝 장면이 다른 점 ${(got.share * 100).toFixed(1)}%`);
    } finally {
        server.closeAllConnections();
        await new Promise(resolve => server.close(resolve));
        await browser.close();
    }
});

// 콤보콘: 600×200(3칸)·400×200(2칸)을 200×200 조각으로 나눠 따로 저장한다. 조각을 같은 시각끼리 나란히 붙이면
// 원래 그림(프레임 번호 막대)이 그대로 나오고, 조각 용량은 같게 맞춘다
check('콤보콘은 조각으로 나눠 저장하고 조각 용량을 맞춘다', { timeout: 240000 }, async () => {
    const browser = await chromium.launch(
        process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: 'chrome' }
    );
    const server = await serve();
    const base = `http://127.0.0.1:${server.address().port}`;
    try {
        const page = await (await browser.newContext()).newPage();
        await onlyLocal(page, base);
        for (const [format, combo, parts] of [
            ['gif', 'combo3', 3],
            ['webp', 'combo2', 2],
        ]) {
            await page.goto(`${base}/webp-maker.html`);
            await page.setInputFiles('#file', path.join(ROOT, 'tests/fixtures', 'frames-30fps.webm'));
            await page.waitForFunction(() => !document.getElementById('convert').disabled, null, { timeout: 20000 });
            await page.evaluate(
                ([format, combo]) => {
                    const set = (id, v) => {
                        const el = document.getElementById(id);
                        el.value = v;
                        el.dispatchEvent(new Event('input', { bubbles: true }));
                        el.dispatchEvent(new Event('change', { bubbles: true }));
                    };
                    set('format', format);
                    set('fps', 15);
                    set('start', 0);
                    set('end', 2);
                    set('sizeMode', combo);
                    set('fit', 'stretch');
                    if (format === 'webp' && !document.getElementById('lossless').checked)
                        document.getElementById('lossless').click();
                },
                [format, combo]
            );
            await page.click('#convert');
            await page.waitForFunction(() => document.querySelectorAll('#partLinks a.sub').length > 0, null, {
                timeout: 120000,
            });
            const got = await page.evaluate(async () => {
                const links = [...document.querySelectorAll('#partLinks a.sub')];
                const pieces = [];
                for (const a of links) {
                    const blob = await (await fetch(a.href)).blob();
                    const decoder = new ImageDecoder({ data: await blob.arrayBuffer(), type: blob.type });
                    await decoder.tracks.ready;
                    const frames = [];
                    let t = 0;
                    for (let i = 0; i < decoder.tracks.selectedTrack.frameCount; i++) {
                        const { image } = await decoder.decode({ frameIndex: i });
                        const c = new OffscreenCanvas(image.displayWidth, image.displayHeight);
                        c.getContext('2d').drawImage(image, 0, 0);
                        const ms = Math.round(image.duration / 1000);
                        frames.push({ from: t, to: t + ms, c });
                        t += ms;
                        image.close();
                    }
                    pieces.push({
                        size: blob.size,
                        name: a.download,
                        w: frames[0].c.width,
                        h: frames[0].c.height,
                        frames,
                        total: t,
                    });
                }
                // 장면마다(가운데 시각) 각 조각에서 그 시각 장면을 골라 나란히 붙이고 막대를 읽는다
                const W = pieces.reduce((a, p) => a + p.w, 0);
                const H = pieces[0].h;
                const wide = new OffscreenCanvas(W, H);
                const ctx = wide.getContext('2d');
                const numbers = [];
                for (const { from, to } of pieces[0].frames) {
                    const t = (from + to) / 2;
                    let x = 0;
                    for (const p of pieces) {
                        ctx.drawImage(p.frames.find(f => t >= f.from && t < f.to).c, x, 0);
                        x += p.w;
                    }
                    let n = 0;
                    for (let b = 0; b < 8; b++)
                        if (ctx.getImageData(Math.floor(((b + 0.5) * W) / 8), H >> 1, 1, 1).data[0] > 128) n |= 1 << b;
                    numbers.push(n);
                }
                return {
                    pieces: pieces.map(({ size, name, w, h, total, frames }) => ({
                        size,
                        name,
                        w,
                        h,
                        total,
                        durations: frames.map(f => f.to - f.from),
                    })),
                    numbers,
                };
            });
            assert.equal(got.pieces.length, parts, format);
            for (const p of got.pieces) {
                assert.deepEqual([p.w, p.h], [200, 200], `${format} 조각 크기`);
                assert.equal(p.total, got.pieces[0].total, `${format} 조각 길이`);
                // 조각들은 장면 수와 간격이 모두 같고, 간격은 하나로 맞춘다(30fps 원본 15fps → GIF 0.07초, WebP 67ms)
                assert.deepEqual(p.durations, got.pieces[0].durations, `${format} 조각 장면 간격`);
                assert.ok(
                    Math.abs(p.size - got.pieces[0].size) <= 8,
                    `${format} 조각 용량 ${p.size} vs ${got.pieces[0].size}`
                );
            }
            assert.match(got.pieces[0].name, new RegExp(`_combo1of${parts}\\.${format}$`));
            // 모두 받기: 조각을 묶은 ZIP 하나(압축 없음)를 받는다. 안의 파일은 조각과 이름·내용이 같다
            const [download] = await Promise.all([
                page.waitForEvent('download'),
                page.click('#partLinks a:not(.sub)[href]'),
            ]);
            assert.match(download.suggestedFilename(), /_combo\.zip$/);
            const zip = fs.readFileSync(await download.path());
            const entries = [];
            for (let o = 0; zip.readUInt32LE(o) === 0x04034b50;) {
                const size = zip.readUInt32LE(o + 18);
                const nameLen = zip.readUInt16LE(o + 26);
                const start = o + 30 + nameLen + zip.readUInt16LE(o + 28);
                entries.push([zip.toString('utf8', o + 30, o + 30 + nameLen), zip.subarray(start, start + size)]);
                o = start + size;
            }
            const want = await page.evaluate(async () =>
                Promise.all(
                    [...document.querySelectorAll('#partLinks a.sub')].map(async a => [
                        a.download,
                        Array.from(new Uint8Array(await (await fetch(a.href)).arrayBuffer())),
                    ])
                )
            );
            assert.deepEqual(
                entries.map(([n, b]) => [n, Array.from(b)]),
                want,
                `${format} ZIP 내용`
            );
            const step = format === 'gif' ? 70 : 67;
            assert.deepEqual(new Set(got.pieces[0].durations), new Set([step]), `${format} 간격이 하나`);
            // 원본(30fps) 2장마다 하나씩 고르게 뽑는다(보여 주는 간격 0.07초로 뽑으면 10장마다 한 장을 건너뛰어 끊긴다)
            assert.deepEqual(
                got.numbers,
                Array.from({ length: 30 }, (_, i) => 2 * i),
                `${format} 이어 붙인 막대`
            );
        }
    } finally {
        server.closeAllConnections();
        await new Promise(resolve => server.close(resolve));
        await browser.close();
    }
});

// GIF는 품질 100까지 고를 수 있다. WebP는 품질 100이 무손실이라 99까지만(무손실은 따로 고른다)
check('GIF는 품질 100으로 만들고 WebP로 바꾸면 99로 내린다', { timeout: 120000 }, async () => {
    const browser = await chromium.launch(
        process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: 'chrome' }
    );
    const server = await serve();
    const base = `http://127.0.0.1:${server.address().port}`;
    try {
        const page = await (await browser.newContext()).newPage();
        await onlyLocal(page, base);
        await page.goto(`${base}/webp-maker.html`);
        await page.setInputFiles('#file', path.join(ROOT, 'tests/fixtures', 'still-bg.webm'));
        await page.waitForFunction(() => !document.getElementById('convert').disabled, null, { timeout: 20000 });
        await pickFormat(page, 'gif');
        await page.evaluate(() => {
            const el = document.getElementById('quality');
            el.value = '100';
            el.dispatchEvent(new Event('input', { bubbles: true }));
        });
        assert.equal(await page.inputValue('#quality'), '100');
        await page.click('#convert');
        await page.waitForFunction(() => document.getElementById('resultImg').src.startsWith('blob:'), null, {
            timeout: 60000,
        });
        assert.match(await page.textContent('#resultInfo'), /GIF 품질 100/);
        await pickFormat(page, 'webp');
        assert.equal(await page.inputValue('#quality'), '99');
        assert.equal(await page.getAttribute('#quality', 'max'), '99');
        await pickFormat(page, 'gif');
        assert.equal(await page.getAttribute('#quality', 'max'), '100');
    } finally {
        server.closeAllConnections();
        await new Promise(resolve => server.close(resolve));
        await browser.close();
    }
});

// fine-stripes.png는 2.2px 간격 세로 줄무늬(440×440)다. 80×80으로 줄이면 줄무늬는 너무 촘촘해 회색 한 가지가 맞다.
// 그냥 줄이면 물결무늬(굵은 줄)가 남고, 깔끔하게 줄이기(Lanczos)는 거의 고른 회색이 된다
check('깔끔하게 줄이기는 촘촘한 무늬를 물결무늬 없이 줄인다', { timeout: 120000 }, async () => {
    const browser = await chromium.launch(
        process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: 'chrome' }
    );
    const server = await serve();
    const base = `http://127.0.0.1:${server.address().port}`;
    try {
        const page = await (await browser.newContext()).newPage();
        await onlyLocal(page, base);
        await page.goto(`${base}/webp-maker.html`);
        await page.setInputFiles('#file', path.join(ROOT, 'tests/fixtures', 'fine-stripes.png'));
        await page.waitForFunction(() => !document.getElementById('convert').disabled, null, { timeout: 20000 });
        await pickFormat(page, 'webp');
        const spread = async fine => {
            await page.evaluate(fine => {
                const set = (id, v) => {
                    const el = document.getElementById(id);
                    el.value = v;
                    el.dispatchEvent(new Event('input', { bubbles: true }));
                    el.dispatchEvent(new Event('change', { bubbles: true }));
                };
                set('sizeMode', 'custom');
                set('cw', 80);
                set('ch', 80);
                document.getElementById('lossless').checked = true;
                document.getElementById('fineScale').checked = fine;
                document.getElementById('resultImg').removeAttribute('src');
            }, fine);
            await page.click('#convert');
            await page.waitForFunction(() => document.getElementById('resultImg').src.startsWith('blob:'), null, {
                timeout: 60000,
            });
            // 가운데 줄의 밝기가 얼마나 들쭉날쭉한지(표준편차)
            return page.evaluate(async () => {
                const blob = await (await fetch(document.getElementById('resultImg').src)).blob();
                const decoder = new ImageDecoder({ data: await blob.arrayBuffer(), type: blob.type });
                const { image } = await decoder.decode({ frameIndex: 0 });
                const canvas = new OffscreenCanvas(image.displayWidth, image.displayHeight);
                const ctx = canvas.getContext('2d');
                ctx.drawImage(image, 0, 0);
                const d = ctx.getImageData(4, 40, canvas.width - 8, 1).data;
                const v = [];
                for (let i = 0; i < d.length; i += 4) v.push(d[i]);
                const mean = v.reduce((a, b) => a + b, 0) / v.length;
                return Math.sqrt(v.reduce((a, b) => a + (b - mean) ** 2, 0) / v.length);
            });
        };
        const plain = await spread(false);
        const fine = await spread(true);
        assert.ok(plain > 8, `그냥 줄이면 물결무늬가 남는다(${plain.toFixed(1)})`);
        assert.ok(fine < 3, `깔끔하게 줄이면 고른 회색(${fine.toFixed(1)})`);
    } finally {
        server.closeAllConnections();
        await new Promise(resolve => server.close(resolve));
        await browser.close();
    }
});

// 투명색 '배경만': 가장자리에서 이어진 흰 배경은 지우고, 검은 고리 안의 흰색은 남긴다. '전체'면 안쪽도 지운다
check('투명색은 배경만 지우고 윤곽 안쪽의 같은 색은 남긴다', { timeout: 60000 }, async () => {
    const browser = await chromium.launch(
        process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: 'chrome' }
    );
    const server = await serve();
    const base = `http://127.0.0.1:${server.address().port}`;
    try {
        const page = await (await browser.newContext()).newPage();
        await onlyLocal(page, base);
        await page.goto(`${base}/webp-maker.html`);
        const png = await page.evaluate(() => {
            const c = Object.assign(document.createElement('canvas'), { width: 100, height: 100 });
            const x = c.getContext('2d');
            x.fillStyle = '#fff';
            x.fillRect(0, 0, 100, 100);
            x.lineWidth = 8;
            x.arc(50, 50, 30, 0, Math.PI * 2);
            x.stroke();
            return c.toDataURL().split(',')[1];
        });
        await page.setInputFiles('#file', {
            name: 'ring.png',
            mimeType: 'image/png',
            buffer: Buffer.from(png, 'base64'),
        });
        await page.waitForFunction(() => !document.getElementById('convert').disabled);
        await page.click('[data-v="frame"]');
        // [배경, 고리, 고리 안쪽]의 미리보기 알파
        const alphas = () =>
            page.evaluate(async () => {
                await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
                const pv = document.getElementById('preview');
                const at = (x, y) => pv.getContext('2d').getImageData(pv.width * x, pv.height * y, 1, 1).data[3];
                return [at(0.05, 0.05), at(0.2, 0.5), at(0.5, 0.5)];
            });
        await page.evaluate(() => {
            const el = document.getElementById('keyColor');
            el.value = '#ffffff';
            el.dispatchEvent(new Event('input', { bubbles: true }));
        });
        await page.locator('#keyOn').check();
        assert.deepEqual(await alphas(), [0, 255, 255]);
        await page.click('[data-for="keyArea"] [data-v="all"]');
        assert.deepEqual(await alphas(), [0, 255, 0]);
    } finally {
        server.closeAllConnections();
        await new Promise(resolve => server.close(resolve));
        await browser.close();
    }
});

test('움짤 변환기', { concurrency: 3 }, t => Promise.all(cases.map(args => t.test(...args))));
