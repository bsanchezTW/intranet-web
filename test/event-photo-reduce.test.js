const test = require("node:test");
const assert = require("node:assert/strict");
const { createCanvas, loadImage } = require("@napi-rs/canvas");

const reduce = require("../src/services/media/eventPhotoReduce");
const { planReduction } = require("../scripts/reducir-fotos-eventos");

function noisyJpeg(width, height) {
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext("2d");
  const img = ctx.createImageData(width, height);
  for (let i = 0; i < img.data.length; i += 4) {
    img.data[i] = (i * 7) % 255;
    img.data[i + 1] = (i * 13) % 255;
    img.data[i + 2] = (i * 31) % 255;
    img.data[i + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  return canvas.toBuffer("image/jpeg", 100);
}

test("eventPhotoReduce: lado mayor a 2560 px, JPEG y más liviana", async () => {
  const source = noisyJpeg(3200, 1600);
  const out = await reduce.reduce(source, "Foto 1.PNG");
  assert.ok(out, "debió reducir");
  assert.equal(out.fileName, "Foto 1.jpg");
  assert.ok(out.buffer.length < source.length);
  const img = await loadImage(out.buffer);
  assert.deepEqual([img.width, img.height], [2560, 1280]);
});

test("eventPhotoReduce: no toca GIF ni guarda una copia más pesada", async () => {
  assert.equal(await reduce.reduce(Buffer.from("x"), "anim.gif"), null);
  const big = Buffer.alloc(10);
  assert.equal(await reduce.reduce(big, "a.jpg", { render: async () => Buffer.alloc(20) }), null);
  assert.deepEqual(reduce.targetSize(800, 600), { width: 800, height: 600, scaled: false });
});

test("reducir-fotos-eventos: solo JPEG pesados de la carpeta del evento", () => {
  const MB = 1024 * 1024;
  const files = [
    { relativePath: "eventos/a/f1.jpg", size: 5 * MB },
    { relativePath: "eventos/a/f2.JPEG", size: 3 * MB },
    { relativePath: "eventos/a/chica.jpg", size: MB / 2 },
    { relativePath: "eventos/a/thumbs/f1.jpg", size: 5 * MB },
    { relativePath: "eventos/a/video.mp4", size: 50 * MB },
    { relativePath: "eventos/b/f3.jpg", size: 5 * MB },
    { relativePath: "noticias/x.jpg", size: 5 * MB },
  ];
  assert.deepEqual(planReduction(files).map((f) => f.relativePath), [
    "eventos/a/f1.jpg",
    "eventos/a/f2.JPEG",
    "eventos/b/f3.jpg",
  ]);
  assert.deepEqual(planReduction(files, { evento: "b" }).map((f) => f.relativePath), ["eventos/b/f3.jpg"]);
});
