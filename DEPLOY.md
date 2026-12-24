# Deploying Radixyn Cut to a VPS (Ubuntu, systemd, nginx)

Everything runs as your normal user. The script calls `sudo` only for packages, the systemd unit and nginx.
It never touches other apps' services or existing nginx sites.

## 0. Before you start
- Pick a free port (check with `ss -tlnp`). Default is 8020.
- Have MongoDB ready: a local `mongod`, or an Atlas connection string (safest on a very new Ubuntu release,
  since MongoDB's apt repo may not support it yet).
- Point your domain's A record at the server IP.

## 1. First deploy
```bash
git clone https://github.com/Aadi100/cut.git ~/cut && cd ~/cut
PORT=8020 ./deploy/deploy.sh      # installs packages, creates .env, then stops
nano .env                          # set RCUT_MONGO_URI, RCUT_PUBLIC_URL, RCUT_ADMIN_EMAILS
./deploy/deploy.sh                 # installs, starts, health-checks
```
`RADIXYN_SECRET` is generated for you. Keep `RCUT_OPEN_SERVER=0`.

## 2. Website address and HTTPS
```bash
./deploy/deploy.sh nginx your-domain.example   # adds ONE new nginx site, runs nginx -t, undoes itself on failure
nslookup your-domain.example                    # must show your server IP
sudo certbot --nginx -d your-domain.example
```

## 3. Day to day
| Task | Command |
|---|---|
| Redeploy latest code | `./deploy/deploy.sh` |
| Logs | `./deploy/deploy.sh logs` |
| Status and health | `./deploy/deploy.sh status` |
| Restart | `./deploy/deploy.sh restart` |
| Roll back one deploy | `./deploy/deploy.sh rollback` (then `./deploy/deploy.sh` to go forward) |

Memory cap for renders is 2 GB by default: `MEMMAX=4G ./deploy/deploy.sh` to change it.

## 4. Checks
```bash
sudo systemctl is-active radixyn-cut
ss -tlnp | grep 8020
curl -s -o /dev/null -w '%{http_code}\n' https://your-domain.example/          # 200
curl -s -o /dev/null -w '%{http_code}\n' https://your-domain.example/docs      # 404
sudo journalctl -u radixyn-cut -n 50 --no-pager
```

## Notes
- Back up the MongoDB database and the `data/` folder (uploads and renders).
- Firewall: allow only 22, 80 and 443 (`sudo ufw allow 22,80,443/tcp`); check `sudo ufw status` first.
- Keep `.env` out of git and mode 600. If a key is ever pasted somewhere public, rotate it.
