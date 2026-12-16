// Temporary content from the TV Display MCP. Images stay images; text is always plain text.
export function createDisplay({ parent, now = () => Date.now() }) {
  const box = document.createElement("section");
  box.id = "tv-display";
  box.setAttribute("aria-live", "polite");
  const image = document.createElement("img");
  image.alt = "";
  image.referrerPolicy = "no-referrer";
  const words = document.createElement("div");
  words.className = "display-words";
  const title = document.createElement("div");
  title.className = "display-title";
  const text = document.createElement("div");
  text.className = "display-text";
  const note = document.createElement("div");
  note.className = "display-note";
  words.append(title, text, note);
  box.append(image, words);
  parent.append(box);
  let current = null;
  let timer = null;
  let shape = "landscape";
  let requestedShape = "auto";
  let loadingId = null;

  function fitText() {
    if (!current || box.clientHeight === 0) return;
    const small = box.classList.contains("aside");
    let size = small ? 36 : shape === "portrait" ? 64 : 88;
    const minimum = small ? 18 : 32;
    text.style.fontSize = `${size}px`;
    while ((words.scrollHeight > words.clientHeight || text.scrollWidth > text.clientWidth) && size > minimum) {
      size -= 2;
      text.style.fontSize = `${size}px`;
    }
  }

  function setShape(next) {
    shape = next;
    box.classList.toggle("portrait", next === "portrait");
    requestAnimationFrame(fitText);
  }

  function hide() {
    clearTimeout(timer);
    timer = null;
    current = null;
    loadingId = null;
    box.classList.remove("shown");
    box.setAttribute("aria-hidden", "true");
  }

  function scheduleExpiration(id) {
    if (current?.id !== id) return;
    const remaining = current.expiresAt - now();
    if (remaining <= 0) { hide(); return; }
    timer = setTimeout(() => scheduleExpiration(id), Math.min(remaining, 2_147_483_647));
  }

  function set(content, { door = false, video = false } = {}) {
    box.classList.toggle("aside", door);
    box.classList.toggle("with-video", video);
    if (!content || !Number.isFinite(content.expiresAt) || content.expiresAt <= now()) {
      hide();
      return;
    }
    if (current?.id === content.id) {
      requestAnimationFrame(fitText);
      return;
    }
    clearTimeout(timer);
    current = content;
    loadingId = content.id;
    requestedShape = content.orientation ?? "auto";
    const kind = ["text", "image", "alert"].includes(content.kind) ? content.kind : "text";
    const tone = ["info", "success", "warning", "urgent"].includes(content.tone) ? content.tone : "info";
    box.dataset.kind = kind;
    box.dataset.tone = tone;
    box.classList.remove("image-loaded", "image-error");
    title.textContent = content.title ?? "";
    text.textContent = content.text ?? "";
    note.textContent = "";
    setShape(requestedShape === "portrait" || (requestedShape === "auto" && kind === "alert") ? "portrait" : "landscape");
    image.onload = () => {
      if (loadingId !== content.id || kind !== "image") return;
      box.classList.add("image-loaded");
      if (requestedShape === "auto") setShape(image.naturalHeight > image.naturalWidth ? "portrait" : "landscape");
      requestAnimationFrame(fitText);
    };
    image.onerror = () => {
      if (loadingId !== content.id || kind !== "image") return;
      box.classList.add("image-error");
      note.textContent = "Image unavailable";
      requestAnimationFrame(fitText);
    };
    if (kind === "image" && typeof content.image_url === "string" && /^(https?:\/\/|data:image\/(png|jpe?g|webp|svg\+xml)[;,])/i.test(content.image_url)) {
      image.src = content.image_url;
      image.alt = content.title ?? content.text ?? "Image shown on the TV";
    } else {
      image.removeAttribute("src");
    }
    box.classList.add("shown");
    box.setAttribute("aria-hidden", "false");
    scheduleExpiration(content.id);
    requestAnimationFrame(fitText);
  }

  // Layout changes animate for 650 ms; fit once more after the new size settles.
  box.addEventListener("transitionend", fitText);
  return { set, clear: hide, element: box };
}
