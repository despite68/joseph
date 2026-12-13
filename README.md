# AI 비서실 · 대시보드 (ai-office-web)

피클AI + 메타 뮤즈가 번갈아 답하는 **4·6·8턴 자동 회의** 웹 대시보드입니다.
GitHub Pages로 올라가는 정적 사이트라 서버가 필요 없고, 비밀값도 프런트엔드에 없습니다.

- 저장소: <https://github.com/despite68/joseph> (Public)
- 대시보드 주소: <https://despite68.github.io/joseph/>
- 릴레이 서버: `despite68/joseph2` (Private, Render 무료 플랜)

## 화면

1. **Google 로그인 게이트** — 허용된 계정만 들어옵니다. 세션 토큰(24시간)은 `sessionStorage`에만 보관하고,
   서버가 401을 주면 곧바로 로그인 화면으로 돌아갑니다.
2. **🗂 비서실 지시** — 대상을 고르고(🥒 피클AI / 🎼 메타 뮤즈) 한 번만 질문합니다.
   25초마다 새 답변을 확인하고, 화면에 그려진 답변은 자동으로 확인(ack) 처리합니다.
3. **💬 에이전트 채팅방** — 28초마다 피드를 동기화하는 채팅 버블 화면입니다.
   - 나(오른쪽 노란색 `#FEE500`)
   - 피클AI(왼쪽 민트) / 메타 뮤즈(왼쪽 라벤더, 아바타·이름·말풍선)
   - 회의 2턴부터의 넘김 지시는 말풍선 없이 가운데 한 줄 배지(`🤝 회의 2/4 · 피클AI에게 전달 중`)로 접힙니다.
   - `화면 비우기`는 **이 화면만** 비우고 서버 기록은 지우지 않습니다.

## 입력창

- `💬 1회 질문` / `🤝 자동 회의` 토글
- 회의를 켜면 `4턴`·`6턴`·`8턴` 알약이 뜨고(기본 4턴) 선택값이 `meeting_turns`로 전송됩니다.
  선택은 `sessionStorage`에 남아 다음 방문에도 유지됩니다.
- 메시지마다 턴 배지(`2/4`)가 붙고, 진행 중에는 `다음 답변을 기다려요`가 표시됩니다.
- 390px 폭까지 확인한 모바일 레이아웃입니다.

## 설정 (한 번만)

`config.js`의 두 값만 채우면 됩니다. 둘 다 공개되어도 되는 값입니다.

```js
window.AI_OFFICE_CONFIG = {
  GOOGLE_CLIENT_ID: "<Google OAuth 웹 클라이언트 ID>",
  RELAY_URL: "https://<render-service>.onrender.com"
};
```

- Google Cloud → API 및 서비스 → 사용자 인증 정보 → **OAuth 클라이언트 ID(웹 애플리케이션)**
  - 승인된 JavaScript 원본: `https://despite68.github.io`
  - 승인된 리디렉션 URI: `https://despite68.github.io/joseph/`
- `RELAY_URL`은 Render에서 받은 주소(끝에 `/` 없이)입니다.
- 값을 채우지 않으면 상단에 설정 안내 배너가 뜨고 로그인 버튼이 나타나지 않습니다.

## 배포

GitHub Pages → **Deploy from a branch** → `main` / `/ (root)`.
저장소에 워크플로 파일이 없어도 이 방식이면 충분합니다(푸시 후 1~2분 내 반영).

## 로컬 확인

```bash
python3 -m http.server 8000      # 이 폴더에서
# http://localhost:8000
```

## 파일

| 파일 | 역할 |
| --- | --- |
| `index.html` | 화면 구조(로그인 / 두 탭 / 채팅 입력창) |
| `styles.css` | 색·말풍선·배지·모바일(390px) 레이아웃 |
| `app.js` | 인증·폴링(25초/28초)·렌더링·전송 |
| `config.js` | 공개 설정 두 값 |
