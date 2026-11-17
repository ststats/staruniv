/*! gifski 1.x (gifski-lite, 한 장씩 받아 바로 줄이게 고침) | AGPL-3.0 | gifski (c) Kornel Lesiński https://github.com/ImageOptim/gifski | gifski-lite https://github.com/jamsinclair/gifski-lite | 고친 소스: scripts/gifski_stream(한 장씩 받기, 안 바뀐 곳은 다시 그리지 않기) */
// webp-maker.js가 보낸 장면을 한 장씩 gifski(gifski.wasm)에 넣어 GIF 하나로 만든다. gifski는 장면 사이 색을 함께 골라
// GIF 한 장면에 수천 색을 쓴다. 장면을 다 모으지 않고 들어오는 대로 줄여서, 메모리는 앞뒤 몇 장만큼만 쓰고 영상 전체가
// 한 흐름으로 이어진다(나눠 줄이면 나눈 곳마다 색이 달라져 출렁인다).
// { id, type: 'start', w, h, quality, keep(안 바뀐 장면도 다 쓴다) } → 준비 / { id, type: 'add', pixels, time(ms) } / { id, type: 'finish' } → { id, gif }
// 실패하면 { id, error }
let wasm, stream, w, h;
const out = [];
const ready = fetch('gifski.wasm')
    .then(r => r.arrayBuffer())
    .then(bytes => WebAssembly.instantiate(bytes, {}))
    .then(r => (wasm = r.instance.exports));

// 지금까지 나온 GIF 바이트를 옮겨 받는다
function drain() {
    const len = wasm.gs_out_len(stream);
    if (len) out.push(new Uint8Array(wasm.memory.buffer, wasm.gs_out_ptr(stream), len).slice());
    wasm.gs_out_clear(stream);
}

onmessage = async ({ data }) => {
    const { id, type } = data;
    try {
        await ready;
        if (type === 'start') {
            ({ w, h } = data);
            stream = wasm.gs_new(w, h, data.quality, data.keep ? 1 : 0);
            if (!stream) throw new Error('gifski를 시작하지 못했어요');
            postMessage({ id });
        } else if (type === 'add') {
            const p = wasm.gs_alloc(w * h * 4);
            new Uint8Array(wasm.memory.buffer, p, w * h * 4).set(data.pixels);
            if (wasm.gs_add(stream, p, data.time)) throw new Error('장면을 넣지 못했어요');
            drain();
            postMessage({ id });
        } else if (type === 'finish') {
            if (wasm.gs_finish(stream)) throw new Error('GIF를 마무리하지 못했어요');
            drain();
            wasm.gs_free(stream);
            const gif = new Uint8Array(out.reduce((n, b) => n + b.length, 0));
            out.reduce((o, b) => (gif.set(b, o), o + b.length), 0);
            postMessage({ id, gif }, [gif.buffer]);
        }
    } catch (err) {
        postMessage({ id, error: String(err) });
    }
};
