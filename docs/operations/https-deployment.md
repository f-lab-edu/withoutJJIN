# EC2 HTTPS 적용과 인증서 갱신

## 적용 구성

공개 주소는 https://withoutjjin.kr 이다.

```text
브라우저 → HTTPS 443 → Nginx → 내부 HTTP 8080 → Spring Boot
```

| 구성 | 역할 |
| --- | --- |
| Nginx 80 | HTTP-01 확인 파일 제공, 일반 HTTP 요청의 HTTPS 리디렉션 |
| Nginx 443 | TLS 연결 및 서비스 요청 처리 |
| Spring 8080 | 호스트의 `127.0.0.1`에만 공개 |
| MySQL·Gotenberg | 호스트 포트를 공개하지 않음 |

기본 컨테이너 구성은 [Docker 배포 문서](docker-deployment.md)를 참고한다.
서비스 작업 경로는 `/home/ubuntu/withoutjjin-deploy`이며, 서버의 `.env.docker`를 사용한다.

## 인증서와 공유 볼륨

| 볼륨 | Certbot | Nginx |
| --- | --- | --- |
| `certbot-webroot` | 도메인 확인 파일 작성 | 확인 파일 읽기 |
| `letsencrypt` | 인증서·개인 키·갱신 정보 저장 | 인증서·개인 키 읽기 |

Nginx는 두 볼륨을 읽기 전용으로 연결한다.
Certbot 임시 컨테이너가 종료되어도 인증서와 갱신 정보는 볼륨에 남는다.

- 인증서: `/etc/letsencrypt/live/withoutjjin.kr/fullchain.pem`
- 개인 키: `/etc/letsencrypt/live/withoutjjin.kr/privkey.pem`

인증서와 개인 키를 Git이나 애플리케이션 이미지에 포함하지 않는다.
컨테이너를 재생성할 때도 인증서와 DB 볼륨은 보존한다.

## 최초 인증서 발급과 HTTPS 전환

먼저 DNS A 레코드가 EC2의 공개 주소를 가리키도록 하고,
EC2 보안 그룹에서 공개 HTTP 80·HTTPS 443 접근을 허용한다.
관리용 SSH 22는 관리자의 접속 IP로 제한한다.

현재 저장소의 Nginx 설정은 발급된 인증서가 있어야 시작할 수 있다.
인증서가 없는 새 환경에서는 임시 HTTP 전용 설정으로 Nginx를 먼저 시작해야 한다.
이때 인증서 경로를 참조하는 443 서버 블록은 사용하지 않고,
`/.well-known/acme-challenge/` 요청을 `/var/www/certbot`에서 제공한다.
확인 파일을 공개 도메인으로 조회할 수 있는지 검사한 뒤 인증서를 발급한다.

아래 명령은 **EC2 Ubuntu 터미널**에서 실행한다. Windows의 로컬 경로를 사용하지 않는다.

```sh
cd /home/ubuntu/withoutjjin-deploy

sudo docker compose --env-file .env.docker -f docker-compose.deploy.yaml \
    run --rm --no-deps certbot certonly --webroot \
    --webroot-path /var/www/certbot --domain withoutjjin.kr
```

발급 완료 후 저장소의 HTTPS Nginx 설정을 적용하고 문법을 검사한다.
Compose의 `443:443` 포트 공개와 Spring 환경변수도 함께 반영한다.
Nginx 설정 파일만 바꾸고 `up -d`를 실행하면 재생성이 생략될 수 있으므로,
최초 HTTPS 전환 시에는 검사 후 Nginx를 재생성하거나 reload해야 한다.
Compose 환경변수 변경은 app 컨테이너를 재생성해서 반영한다.

HTTP의 일반 요청에는 HTTPS 주소로 301 응답을 보내고,
HTTP-01 경로는 발급·갱신을 위해 HTTP로 유지한다.
처음 HTTP로 보낸 요청 자체가 암호화되는 것은 아니며,
브라우저가 안내받은 HTTPS 주소로 다시 연결한 뒤부터 TLS로 보호된다.

## Spring 프록시 헤더 처리

Nginx가 Spring에 원래 접속 정보를 전달한다.

- `X-Forwarded-Proto: https`
- `X-Forwarded-Host: withoutjjin.kr`
- `X-Forwarded-Port: 443`

app 환경변수의 `SERVER_FORWARD_HEADERS_STRATEGY=framework`로
Spring이 이 정보를 요청 처리에 반영하도록 한다.
Nginx와 Spring 사이의 HTTP 통신 자체가 HTTPS로 바뀌는 것은 아니다.
이 방식으로 공개 도메인의 Google 로그인까지 검증했다.
Tomcat의 `native` 방식과 성능을 비교하거나, `framework`만 필요한 요구사항을 확인한 것은 아니다.

## Google OAuth와 S3 CORS

Google OAuth 클라이언트의 승인된 리디렉션 URI에 다음 주소를 추가한다.

```text
https://withoutjjin.kr/login/oauth2/code/google
```

S3 CORS의 업로드 `PUT` 규칙과 조회 `GET`·`HEAD` 규칙의 `AllowedOrigins`에
`https://withoutjjin.kr`을 추가했다. 기존 `http://localhost:8080` 주소와
메서드·허용 헤더·노출 헤더 설정은 유지했다. S3 버킷 자체는 변경하지 않았다.
CORS 설정은 객체 접근 권한을 대신 부여하는 설정이 아니다.

## 인증서 자동 갱신

관련 파일:

- [`deploy/renew-certificates.sh`](../../deploy/renew-certificates.sh)
- [`deploy/systemd/withoutjjin-certbot-renew.service`](../../deploy/systemd/withoutjjin-certbot-renew.service)
- [`deploy/systemd/withoutjjin-certbot-renew.timer`](../../deploy/systemd/withoutjjin-certbot-renew.timer)

Ubuntu의 systemd가 갱신 스크립트를 실행한다.
Certbot과 Nginx는 계속 Docker 컨테이너로 실행한다.
서비스·타이머 파일은 `/etc/systemd/system/`에 설치한다.

한국 시간 매일 03시·15시를 기준으로 최대 1시간 임의 지연 후 실행한다.
서버 중지로 놓친 일정은 타이머 재활성화 시 보충 실행한다.
검사는 하루 두 번 실행하지만 실제 인증서 갱신은 Certbot이 필요하다고 판단한 경우에만 수행한다.

스크립트 실행 순서:

1. Certbot으로 갱신 필요 여부 확인 및 필요한 인증서 갱신
2. Nginx 설정과 인증서 검사
3. Nginx reload

실제 갱신이 없었던 경우에도 검사 성공 후 Nginx를 reload한다.
갱신이나 검사 명령이 실패하면 이후 명령은 실행하지 않고 서비스가 실패 상태를 기록한다.

다음 명령도 **EC2 Ubuntu 터미널**에서 실행한다.

```sh
cd /home/ubuntu/withoutjjin-deploy

sudo install -m 644 deploy/systemd/withoutjjin-certbot-renew.service \
    deploy/systemd/withoutjjin-certbot-renew.timer /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl start withoutjjin-certbot-renew.service
sudo systemctl enable --now withoutjjin-certbot-renew.timer
```

수동 실행 결과, 다음 실행 시각과 로그 확인:

```sh
sudo systemctl show withoutjjin-certbot-renew.service \
    -p Result -p ExecMainStatus
sudo systemctl list-timers --all withoutjjin-certbot-renew.timer
sudo journalctl -u withoutjjin-certbot-renew.service -n 100 --no-pager
```

정상적인 수동 실행 결과는 `Result=success`, `ExecMainStatus=0`이다.
`Type=oneshot` 서비스는 실행이 끝나면 inactive 상태가 될 수 있다.
정기 실행을 기다리는 타이머의 active 상태와 구분해서 확인한다.
타이머 목록의 시각은 서버 시간대인 UTC로 표시될 수 있다.

## 이번 배포에서 확인한 결과

- HTTP-01 공유 볼륨의 테스트 파일을 공개 HTTP 주소로 조회
- 인증서 발급 성공; 발급 결과에 표시된 만료일은 2027-03-03
- 공개 HTTP 요청의 HTTPS 301 리디렉션
- 인증서 검증 오류 없는 HTTPS 200 응답
- 공개 도메인에서 Google 로그인
- S3 CORS 변경 후 공개 도메인에서 PDF 조회
- `certbot renew --dry-run` 모의 갱신 성공
- 셸 스크립트 및 systemd 설정 문법 검사 통과
- 갱신 서비스 수동 실행: `Result=success`, `ExecMainStatus=0`
- 갱신 타이머 active 상태와 다음 실행 예약 확인

실제 운영 인증서가 만료 시점에 갱신된 결과는 아직 확인하지 않았다.
타이머에 의한 자동 실행 로그도 위의 수동 실행 결과와 구분해 별도로 확인한다.
피드백·공유 초대·멤버 관리·버전 삭제의 공개 도메인 시나리오는 이번 확인 목록에 포함하지 않았다.

## 참고

- [Certbot 인증서 갱신](https://eff-certbot.readthedocs.io/en/stable/using.html#renewing-certificates)
- [Nginx HTTPS 설정](https://nginx.org/en/docs/http/configuring_https_servers.html)
- [systemd 타이머](https://www.freedesktop.org/software/systemd/man/latest/systemd.timer.html)
- [Spring Boot 프록시 헤더 처리](https://docs.spring.io/spring-boot/4.0/how-to/webserver.html)
- [S3 CORS](https://docs.aws.amazon.com/AmazonS3/latest/userguide/cors.html)
