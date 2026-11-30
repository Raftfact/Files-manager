# GitHub и автодеплой на Ubuntu

## Как работает выкладка

`.github/workflows/deploy.yml` запускается после каждого push в `main` или
вручную через GitHub Actions. Self-hosted runner на Ubuntu-сервере получает
задачу, собирает Docker-образ из конкретного коммита, запускает Compose и
проверяет ответ `http://127.0.0.1:8080/`.

Runner сам устанавливает исходящее соединение с GitHub; входящий SSH-порт и
SSH-ключ сервера в GitHub Actions secrets для этой схемы не нужны. Workflow не
запускается на pull request. Ветка `main` должна быть доступна на запись только
доверенным владельцам проекта: job runner имеет доступ к Docker на сервере.

## 1. Создать публичный репозиторий

Создайте на GitHub репозиторий `Files-manager` с веткой по умолчанию `main`.
При создании выберите **Public** и не добавляйте автоматически README, лицензию
или `.gitignore` — они уже есть локально.

Перед первым push убедитесь, что `.env` не добавлен в Git. В репозитории должен
быть только `.env.example`; в нём нет паролей и session secret.

Пример первой публикации из корня проекта:

```sh
git init -b main
git add .
git status --short
git check-ignore -v .env
git commit -m "Initial file sharing prototype"
git remote add origin https://github.com/<GITHUB-USER>/Files-manager.git
git push -u origin main
```

Проверьте `git status --short` и список staged-файлов до commit; `.env`,
`node_modules/` и `data/` не должны попасть в него. После этого последующие
коммиты в `main` автоматически запускают деплой.

## 2. Подготовить сервер

На Ubuntu-сервере установите Docker Engine с Compose plugin и `curl`. Создайте
пользователя для runner и каталог окружения. Пользователь runner должен иметь
доступ к Docker и каталогу деплоя.

Docker group фактически даёт root-доступ к серверу. Используйте отдельного
пользователя и не запускайте runner от root. Ограничьте запись в `main`
доверенными участниками.

Создайте на сервере файл `/opt/raftfact-files/.env` с правами только для
пользователя runner:

```dotenv
POSTGRES_DB=files
POSTGRES_USER=files
POSTGRES_PASSWORD=<длинный случайный пароль>
SESSION_SECRET=<случайная строка минимум 32 символа>
```

Значения генерируются и сохраняются непосредственно на сервере. Не добавляйте
их в репозиторий или GitHub Actions. Каталог `/opt/raftfact-files` должен быть
доступен пользователю runner.

Пример подготовки каталога (замените `deploy` на имя пользователя runner):

```sh
sudo install -d -o deploy -g deploy -m 700 /opt/raftfact-files
sudo -u deploy nano /opt/raftfact-files/.env
sudo chmod 600 /opt/raftfact-files/.env
```

## 3. Зарегистрировать self-hosted runner

1. Откройте репозиторий на GitHub: **Settings → Actions → Runners → New
   self-hosted runner**.
2. Выберите Linux и архитектуру сервера, затем выполняйте команды, показанные
   GitHub, от пользователя runner.
3. Установите runner как системную службу и запустите её, следуя инструкциям
   GitHub. Статус runner должен стать **Idle/Online**.
4. Убедитесь, что этот пользователь может выполнять `docker compose version`,
   `curl --version` и читать `/opt/raftfact-files/.env`.

Не добавляйте runner к общедоступному пулу организации. Привяжите его только к
этому репозиторию.

## 4. Подключить домен

Настройте DNS `files.raftfact.ru` на сервер и HTTPS reverse proxy на
`http://127.0.0.1:8080`. Для Nginx задайте `client_max_body_size 110m;`.
TLS-сертификат обслуживается reverse proxy; приложение внутри Compose работает
по HTTP.

## Проверка и обслуживание

- Откройте вкладку **Actions** репозитория и проверьте последний run `Deploy`.
- При сбое смотрите логи job и `docker compose -p files-manager logs app db`
  на сервере.
- Compose project name в workflow зафиксирован как `files-manager`. Он
  сохраняет имена volumes `files-manager_uploads` и
  `files-manager_database` для последующих выкладок.
- Храните резервные копии обоих volumes вне сервера. Для обновления вручную
  запускайте тот же `docker compose --project-name files-manager ... up --build
  --detach` с env-файлом сервера.
