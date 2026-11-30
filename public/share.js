const token = window.location.pathname.split("/").filter(Boolean).at(-1);
const fileName = document.querySelector("#file-name");
const fileSize = document.querySelector("#file-size");
const preview = document.querySelector("#preview");
const downloadLink = document.querySelector("#download-link");
const shareError = document.querySelector("#share-error");

function formatSize(bytes) {
  if (bytes < 1024) return `${bytes} Б`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} КБ`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} МБ`;
}

fetch(`/api/shared/${encodeURIComponent(token)}`)
  .then(async (response) => {
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Не удалось открыть файл.");
    return data.file;
  })
  .then((file) => {
    document.title = `${file.original_name} · Raftfact Files`;
    fileName.textContent = file.original_name;
    fileSize.textContent = formatSize(Number(file.size_bytes));

    const contentUrl = `/api/shared/${encodeURIComponent(token)}/content`;
    if (file.image_type) {
      const image = document.createElement("img");
      image.src = contentUrl;
      image.alt = file.original_name;
      preview.replaceChildren(image);
    } else {
      downloadLink.href = contentUrl;
      downloadLink.hidden = false;
    }
  })
  .catch((error) => {
    fileName.textContent = "Файл недоступен";
    shareError.textContent = error.message;
    shareError.classList.add("error");
  });
