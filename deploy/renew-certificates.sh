#!/bin/sh
set -eu

cd /home/ubuntu/withoutjjin-deploy

compose() {
    docker compose \
        --env-file .env.docker \
        -f docker-compose.deploy.yaml \
        "$@"
}

# 갱신할 시기가 된 인증서가 있으면 갱신한다.
compose run --rm --no-deps certbot renew --non-interactive

# 검사에 성공하면 Nginx가 인증서를 다시 읽도록 한다.
compose exec -T nginx nginx -t
compose exec -T nginx nginx -s reload