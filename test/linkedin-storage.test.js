const { describe, it } = require("node:test");
const assert = require("node:assert/strict");

process.env.COUNTRY = process.env.COUNTRY || "CL";

const linkedin = require("../src/services/linkedinService");
const { planDeletion, storedPathFromUrl } = require("../scripts/limpiar-linkedin-storage");

/**
 * Imágenes del feed de LinkedIn en el Storage: una por publicación, en una
 * ruta fija. Antes cada ronda subía copias nuevas (~100 MB al día).
 */

const LINK = "https://www.linkedin.com/feed/update/urn%3Ali%3Ashare%3A7531707925795336192";

function fakeStorage() {
  const uploads = [];
  return {
    uploads,
    deps: {
      download: async () => Buffer.from("jpeg"),
      upload: async (buffer, relativePath, options) => {
        uploads.push({ relativePath, options });
      },
    },
  };
}

describe("linkedin — imágenes en el Storage", () => {
  it("la misma publicación va siempre a la misma ruta, con upsert", async () => {
    const { uploads, deps } = fakeStorage();
    const a = await linkedin.persistImageToStorage("https://media.licdn.com/x.jpg?e=1", LINK, deps);
    const b = await linkedin.persistImageToStorage("https://media.licdn.com/x.jpg?e=2", LINK, deps);
    assert.equal(a, b);
    assert.match(a, /^\/content\/linkedin_posts\/[^/]+\.jpg$/);
    assert.equal(uploads.length, 2);
    assert.equal(uploads[0].relativePath, uploads[1].relativePath, "nunca un nombre nuevo");
    assert.equal(uploads[0].options.upsert, true);
  });

  it("reutiliza la imagen ya guardada aunque otra publicación no tenga imagen", async () => {
    const { uploads, deps } = fakeStorage();
    const cached = [
      { link_url: LINK, image_url: "/content/linkedin_posts/guardada.jpg", text: "a" },
      { link_url: "https://www.linkedin.com/feed/update/video", image_url: "/img/fondo-home.png", text: "b" },
    ];
    const parsed = [
      { link_url: LINK, image_url: "https://media.licdn.com/x.jpg", text: "a" },
      { link_url: "https://www.linkedin.com/feed/update/video", image_url: "/img/fondo-home.png", text: "b" },
    ];
    const posts = await linkedin.enrichPostsWithStoredImages(parsed, cached, deps);
    assert.equal(uploads.length, 0, "no descarga ni sube nada");
    assert.deepEqual(posts.map((p) => p.image_url), ["/content/linkedin_posts/guardada.jpg", "/img/fondo-home.png"]);
  });

  it("una publicación nueva sí se sube", async () => {
    const { uploads, deps } = fakeStorage();
    const posts = await linkedin.enrichPostsWithStoredImages(
      [{ link_url: LINK, image_url: "https://media.licdn.com/nueva.png", text: "a" }],
      [],
      deps,
    );
    assert.equal(uploads.length, 1);
    assert.match(posts[0].image_url, /\.png$/);
  });
});

describe("scripts/limpiar-linkedin-storage", () => {
  const now = Date.UTC(2026, 11, 9, 12);
  const old = new Date(now - 2 * 24 * 60 * 60 * 1000);

  it("borra lo que no usa la tabla, nunca lo que usa ni lo de la última hora", () => {
    const files = [
      { relativePath: "linkedin_posts/en-uso.jpg", created_at: old },
      { relativePath: "linkedin_posts/copia-1.jpg", created_at: old },
      { relativePath: "linkedin_posts/copia-2.jpg", created_at: old },
      { relativePath: "linkedin_posts/recien-subida.jpg", created_at: new Date(now - 10 * 60 * 1000) },
    ];
    const keep = new Set([storedPathFromUrl("/content/linkedin_posts/en-uso.jpg")]);
    assert.deepEqual(
      planDeletion(files, keep, now).map((f) => f.relativePath),
      ["linkedin_posts/copia-1.jpg", "linkedin_posts/copia-2.jpg"],
    );
  });

  it("lee las rutas de la tabla (codificadas) y descarta las que no son del Storage", () => {
    assert.equal(storedPathFromUrl("/content/linkedin_posts/a%20b.jpg"), "linkedin_posts/a b.jpg");
    assert.equal(storedPathFromUrl("/img/fondo-home.png"), "");
  });
});
