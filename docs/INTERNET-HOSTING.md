# Публичен хостинг в интернет

Това ръководство описва как да публикувате **Christmas Quiz Show** на публичен адрес с HTTPS, така че участниците да се включват през мобилни данни или всяка друга мрежа, без да са в една локална Wi-Fi мрежа.

> **Важно:** проектът е проектиран за **един сървърен процес**. Играта, таймерите и Socket.IO стаите живеят в паметта на процеса, а SQLite е локален файл. Не пускайте няколко копия на `app` зад load balancer. За 500 участника е достатъчна една виртуална машина.

---

## 1. Какво представлява публичното hosting решение

```text
Участници (мобилни данни / всяка мрежа)
                 │ HTTPS + WSS
                 ▼
        [ Caddy — TLS / reverse proxy ]
                 │ HTTP (вътрешна Docker мрежа)
                 ▼
        [ Node.js приложение :3000 ]
                 │
       ┌─────────┴─────────┐
       ▼                   ▼
  SQLite volume       uploads volume
```

- **Caddy** получава публичен домейн, издава автоматично Let's Encrypt сертификат и проксира HTTP/WebSocket към Node.js.
- **Node.js** не е публично достъпен на порт 3000; само Caddy е изложен на 80/443.
- **SQLite** и медията са в Docker volumes, за да оцелеят при рестарт и обновяване.
- **Един app контейнер.** Не използвайте `--scale app=2`.

---

## 2. Необходими ресурси

| Ресурс | Препоръка |
|---|---|
| VPS | 2 vCPU, 4 GB RAM, 40 GB SSD |
| OS | Ubuntu 24.04 LTS |
| Домейн | напр. `quiz.uchilishte.bg` |
| DNS | A запис към публичния IP на VPS |
| Портове | 22 (SSH), 80 и 443 |
| Софтуер | Docker + Docker Compose plugin |
| Локация | възможно най-близо до участниците |

500 Socket.IO клиента са локално тествани с около 124 MB RSS. VPS с 4 GB RAM има достатъчно запас за Node.js, Caddy, TLS, SQLite и uploads. По-малко от 2 GB не се препоръчва за спокойна работа.

### Защо не безплатен PaaS на free tier

Free tier платформи често:

- заспиват при ниска активност;
- имат ефимерен диск (SQLite и медията се губят);
- ограничават WebSocket връзките;
- рестартират процеса по време на игра.

Може да използвате managed платформа, но са ви нужни **persistent disk**, **single instance**, **WebSocket support** и достатъчен лимит за 500 връзки. VPS е най-предвидим.

---

## 3. DNS и домейн

1. Купете/вземете домейн или поддомейн.
2. Създайте **A запис**:

```text
quiz.uchilishte.bg  →  <публичен IPv4 на VPS>
```

3. Изчакайте DNS разпространението:

```bash
nslookup quiz.uchilishte.bg
```

4. Не включвайте Cloudflare proxy (оранжев облак) при първото стартиране. Caddy трябва да получи сертификат по HTTP-01. След като HTTPS работи, може да включите Cloudflare с SSL режим **Full (strict)**.

Без домейн Caddy не може да издаде надежден публичен TLS сертификат. За тест може да използвате `localhost` с вътрешен сертификат, но това не е публичен hosting.

---

## 4. Подготовка на VPS

### 4.1. Вход по SSH

```bash
ssh root@<IP-НА-VPS>
```

### 4.2. Обновяване и базови пакети

```bash
apt update && apt upgrade -y
apt install -y ca-certificates curl git ufw
```

### 4.3. Docker

```bash
curl -fsSL https://get.docker.com | sh
systemctl enable --now docker
docker --version
docker compose version
```

### 4.4. Firewall

```bash
ufw allow OpenSSH
ufw allow 80/tcp
ufw allow 443/tcp
ufw allow 443/udp
ufw enable
ufw status
```

Порт **3000 не се отваря публично** — достъпът е само през Caddy.

### 4.5. Качване на проекта

Вариант А — Git:

```bash
git clone <URL-НА-ВАШЕТО-РЕПОЗИТОРИУМ> /opt/christmas-quiz-show
cd /opt/christmas-quiz-show
```

Вариант Б — от локалния компютър със `scp`:

```bash
scp -r christmas-quiz-show root@<IP>:/opt/
```

---

## 5. Production `.env`

```bash
cd /opt/christmas-quiz-show
cp .env.example .env
nano .env
```

Минимални production стойности:

```env
ADMIN_PASSWORD=Много-Силна-Парола-2026!
PORT=3000
HOST=0.0.0.0
EVENT_NAME=Коледно училищно шоу
MAX_UPLOAD_MB=200
ADMIN_SESSION_HOURS=12
TEST_MODE=0
COOKIE_SECURE=1
TRUST_PROXY=1
LOG_LEVEL=info

# Публичен домейн без https://
DOMAIN=quiz.uchilishte.bg
PUBLIC_URL=https://quiz.uchilishte.bg
```

Важно:

- `DOMAIN` е само хостът, без `https://`.
- `PUBLIC_URL` е пълният URL с `https://`.
- `COOKIE_SECURE=1` изисква HTTPS. Ако отворите сайта по HTTP, admin входът няма да работи.
- `TRUST_PROXY=1` е правилно само при **един** reverse proxy (Caddy). Ако добавите още един proxy, стойността трябва да се коригира.
- `TEST_MODE=0` за истинското събитие.
- `.env` не се качва в Git и не се включва в Docker image.

---

## 6. Стартиране

```bash
docker compose up -d --build
```

Проверка:

```bash
docker compose ps
docker compose logs -f app
docker compose logs -f caddy
```

Caddy ще поиска сертификат автоматично. Първото стартиране може да отнеме 10–60 секунди.

Тест:

```bash
curl https://quiz.uchilishte.bg/api/public/health
```

Очакван резултат:

```json
{
  "ok": true,
  "service": "christmas-quiz-show",
  "db": "ok"
}
```

Отворете:

- `https://quiz.uchilishte.bg/admin`
- `https://quiz.uchilishte.bg/screen`
- `https://quiz.uchilishte.bg/play`

QR кодът в лобито ще сочи към публичния HTTPS адрес.

---

## 7. Обновяване на приложението

```bash
cd /opt/christmas-quiz-show
git pull
docker compose up -d --build
```

Проверете:

```bash
docker compose ps
curl https://quiz.uchilishte.bg/api/public/health
docker compose logs --tail=100 app
```

Named volumes с базата и медията се запазват при `up --build`.

---

## 8. Backup

### Ръчен backup

```bash
docker compose exec app npm run backup
docker compose exec app sh -lc 'ls -1t /app/data/backups | head'
docker compose cp app:/app/data/backups ./backups
```

С медията:

```bash
docker compose exec app npm run backup -- --with-media
docker compose cp app:/app/data/backups ./backups
```

Пазете копие извън VPS — например на вашия компютър или външен диск.

### Важно за Docker volumes

- `docker compose down` **запазва** данните.
- `docker compose down -v` **изтрива** volumes, SQLite и медията. Не използвайте `-v`, освен ако наистина искате пълно изчистване.

---

## 9. Ограничения при публичен hosting

### 9.1. Един app контейнер

Не пускайте:

```bash
docker compose up -d --scale app=3
```

Това би създало три независими GameEngine процеса, които не споделят състояние. Участниците ще попаднат на различни сървъри и играта ще се разпадне.

За хоризонтално мащабиране са нужни поне:

- Redis adapter за Socket.IO;
- споделена база (PostgreSQL);
- shared object storage за медия;
- sticky sessions;
- отделен job/state слой.

Това не е включено в текущата версия. За 500 участника един VPS е достатъчен.

### 9.2. SQLite

SQLite е чудесен за един процес и 500 клиента, но:

- не поставяйте файла на NFS/SMB мрежов диск;
- използвайте локалния SSD на VPS;
- правете редовни backups;
- не стартирайте няколко app контейнера върху един файл.

### 9.3. Видеото

Видеото се излъчва **само към проектора**, не към 500 телефона. Това пази трафика нисък. Но ако проекторът е в училище, а сървърът е на VPS, видеото пътува по интернет до проектора. Уверете се, че училищната интернет връзка е стабилна и има достатъчно upload/download bandwidth за 1080p.

### 9.4. Мобилни мрежи

500 телефона в една зала на мобилни данни могат да натоварят клетките на оператора. Софтуерът може да обслужи 500 Socket.IO клиента, но клетъчната мрежа е извън неговия контрол. Направете реален тест на място.

### 9.5. Скорост и латентност

Сървърът изчислява точките по време на **получаване** на отговора. При интернет игра участници с бавна/нестабилна връзка могат да загубят малка част от точките си спрямо участници с добра връзка. На локална Wi-Fi мрежа латентността е по-еднаква. Ако справедливостта е критична, играйте локално или задайте по-дълги времена.

---

## 10. Сигурност за публичен сайт

- Използвайте дълга, случайна `ADMIN_PASSWORD` (20+ символа).
- Не публикувайте `.env`, архиви или папка `data`.
- Дръжте OS и Docker обновени.
- Ограничете firewall до 22/80/443.
- Не отваряйте порт 3000 публично.
- Направете backup преди и след събитието.
- Ако е възможно, ограничете `/admin` чрез Cloudflare Access, VPN или IP allowlist. Но тогава проверете, че Socket.IO и бисквитката работят.
- Caddy автоматично пренасочва HTTP към HTTPS и управлява сертификатите.
- `COOKIE_SECURE=1` и HTTPS са задължителни за публичен admin достъп.

---

## 11. Полезни команди

```bash
# статус
docker compose ps

# логове
docker compose logs -f app
docker compose logs -f caddy

# рестарт
docker compose restart

# спиране без изтриване на данни
docker compose down

# обновяване
docker compose up -d --build

# backup
docker compose exec app npm run backup

# health
curl https://quiz.uchilishte.bg/api/public/health
```

---

## 12. Кога е по-добре локално

Публичният hosting е удобен, но локалната мрежа остава по-надеждна за голямо училищно събитие, ако:

- няма стабилен интернет в залата;
- 500 телефона ще са на мобилни данни в една сграда;
- видеото трябва да върви без буфериране;
- искате еднаква латентност за всички участници;
- нямате време за реален тест на публичната връзка.

Публичният VPS е правилният избор, когато участниците са на различни места или училището няма локална Wi-Fi инфраструктура, но има интернет.
