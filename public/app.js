const authPanel = document.querySelector("#auth-panel");
const filesPanel = document.querySelector("#files-panel");
const authForm = document.querySelector("#auth-form");
const authMessage = document.querySelector("#auth-message");
const uploadForm = document.querySelector("#upload-form");
const uploadMessage = document.querySelector("#upload-message");
const fileList = document.querySelector("#file-list");
const emptyState = document.querySelector("#empty-state");
const fileCount = document.querySelector("#file-count");
const accountLabel = document.querySelector("#account-label");
const logoutButton = document.querySelector("#logout-button");
const loginTab = document.querySelector("#login-tab");
const registerTab = document.querySelector("#register-tab");
const authSubmit = document.querySelector("#auth-submit");

let csrfToken = "";
let authMode = "login";

async function api(url, options = {}) {
  const headers = new Headers(options.headers || {});
  if (options.method && options.method !== "GET") {
    headers.set("X-CSRF-Token", csrfToken);
  }
  if (options.body && !(options.body instanceof FormData)) {
    headers.set("Content-Type", "application/json");
  }
  const response = await fetch(url, { ...options, headers });
  if (response.status === 204) return null;
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "Запрос не выполнен.");
  return data;
}

function showMessage(element, message, isError = false) {
  element.textContent = message;
  element.classList.toggle("error", isError);
}

function setAuthMode(mode) {
  authMode = mode;
  const isLogin = mode === "login";
  loginTab.classList.toggle("active", isLogin);
  registerTab.classList.toggle("active", !isLogin);
  authSubmit.textContent = isLogin ? "Войти" : "Создать аккаунт";
  authForm.querySelector('[name="password"]').autocomplete = isLogin
    ? "current-password"
    : "new-password";
  showMessage(authMessage, "");
}

function formatSize(bytes) {
  if (bytes < 1024) return `${bytes} Б`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} КБ`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} МБ`;
}

function renderFiles(files) {
  fileList.replaceChildren();
  fileCount.textContent = `${files.length}`;
  emptyState.hidden = files.length > 0;
  for (const file of files) {
    const item = document.createElement("li");
    item.className = "file-item";

    const details = document.createElement("div");
    details.className = "file-details";
    const name = document.createElement("strong");
    name.className = "file-name";
    name.textContent = file.original_name;
    const size = document.createElement("span");
    size.className = "muted";
    size.textContent = formatSize(Number(file.size_bytes));
    details.append(name, size);

    const actions = document.createElement("div");
    actions.className = "file-actions";
    const link = document.createElement("a");
    link.className = "button button-quiet";
    link.href = `/s/${encodeURIComponent(file.share_token)}`;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.textContent = "Открыть";
    const copy = document.createElement("button");
    copy.className = "button button-quiet";
    copy.type = "button";
    copy.textContent = "Копировать ссылку";
    copy.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(new URL(link.href, location.href).href);
        showMessage(uploadMessage, "Ссылка скопирована.");
      } catch {
        showMessage(uploadMessage, "Не удалось скопировать ссылку.", true);
      }
    });
    const remove = document.createElement("button");
    remove.className = "button button-danger";
    remove.type = "button";
    remove.textContent = "Удалить";
    remove.addEventListener("click", async () => {
      if (!window.confirm(`Удалить файл «${file.original_name}»?`)) return;
      try {
        await api(`/api/files/${encodeURIComponent(file.id)}`, { method: "DELETE" });
        await loadFiles();
      } catch (error) {
        showMessage(uploadMessage, error.message, true);
      }
    });
    actions.append(link, copy, remove);
    item.append(details, actions);
    fileList.append(item);
  }
}

async function loadFiles() {
  const data = await api("/api/files");
  renderFiles(data.files);
}

function showUser(user) {
  authPanel.hidden = Boolean(user);
  filesPanel.hidden = !user;
  logoutButton.hidden = !user;
  accountLabel.textContent = user ? user.email : "";
  if (user) loadFiles().catch((error) => showMessage(uploadMessage, error.message, true));
}

authForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!csrfToken) {
    showMessage(authMessage, "Сессия ещё загружается. Повторите попытку.", true);
    return;
  }
  showMessage(authMessage, "");
  const formData = new FormData(authForm);
  const endpoint = authMode === "login" ? "/api/login" : "/api/register";
  try {
    const data = await api(endpoint, {
      method: "POST",
      body: JSON.stringify({
        email: formData.get("email"),
        password: formData.get("password"),
      }),
    });
    csrfToken = data.csrfToken;
    authForm.reset();
    showUser(data.user);
  } catch (error) {
    showMessage(authMessage, error.message, true);
  }
});

uploadForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  showMessage(uploadMessage, "Загружаем…");
  try {
    await api("/api/files", { method: "POST", body: new FormData(uploadForm) });
    uploadForm.reset();
    showMessage(uploadMessage, "Файл загружен.");
    await loadFiles();
  } catch (error) {
    showMessage(uploadMessage, error.message, true);
  }
});

logoutButton.addEventListener("click", async () => {
  try {
    await api("/api/logout", { method: "POST" });
    csrfToken = "";
    showUser(null);
  } catch (error) {
    showMessage(authMessage, error.message, true);
  }
});

loginTab.addEventListener("click", () => setAuthMode("login"));
registerTab.addEventListener("click", () => setAuthMode("register"));

api("/api/session")
  .then((data) => {
    csrfToken = data.csrfToken;
    authSubmit.disabled = false;
    showUser(data.user);
  })
  .catch((error) => showMessage(authMessage, error.message, true));
