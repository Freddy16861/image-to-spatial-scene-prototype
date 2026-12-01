#!/usr/bin/env bash
set -euo pipefail
base=/home/ubuntu/fredepth
release=$base/releases/20261201-initial
tar -xzf /home/ubuntu/fredepth-frontend.tar.gz -C "$release"
python3 -m venv "$release/.venv"
"$release/.venv/bin/pip" install -r "$release/deploy/cloud/requirements.txt"
ln -sfn "$release" "$base/current"
sudo install -d -m 755 /var/www/fredepth /var/www/fredepth-acme
sudo cp -a "$release/dist/." /var/www/fredepth/
cat > "$base/fredepth.service" <<'UNIT'
[Unit]
Description=Fredepth research gateway with Modal GPU
After=network-online.target
[Service]
Type=simple
WorkingDirectory=/home/ubuntu/fredepth/current/deploy/cloud
ExecStart=/home/ubuntu/fredepth/current/.venv/bin/python -m uvicorn web:app --host 127.0.0.1 --port 8768 --proxy-headers --forwarded-allow-ips=127.0.0.1 --no-access-log
Environment=MODAL_PROFILE=oracle-vps
Environment=FREDEPTH_DATA=/home/ubuntu/fredepth/shared
Environment=FREDEPTH_DAILY_LIMIT=3
Environment=PYTHONUNBUFFERED=1
UMask=0077
Restart=on-failure
RestartSec=3
KillMode=control-group
TimeoutStopSec=330
NoNewPrivileges=true
PrivateTmp=true
[Install]
WantedBy=default.target
UNIT
install -m 644 "$base/fredepth.service" /home/ubuntu/.config/systemd/user/fredepth.service
systemctl --user daemon-reload
systemctl --user enable --now fredepth.service
cat > "$base/nginx-http.conf" <<'NGINX'
server {
    listen 80;
    listen [::]:80;
    server_name fredepth.freclcly.cn;
    location ^~ /.well-known/acme-challenge/ { root /var/www/fredepth-acme; }
    location / { return 503; }
}
NGINX
sudo install -m 644 "$base/nginx-http.conf" /etc/nginx/sites-available/fredepth
sudo ln -sfn /etc/nginx/sites-available/fredepth /etc/nginx/sites-enabled/fredepth
sudo nginx -t
sudo systemctl reload nginx
curl -fsS http://127.0.0.1:8768/health
echo 'Fredepth CPU gateway installed'
