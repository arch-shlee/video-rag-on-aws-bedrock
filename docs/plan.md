# Video RAG on AWS Bedrock — 프로젝트 계획서

## 1. 목표

트웰브랩스의 Marengo 3.0(임베딩)과 Pegasus 1.2(추론) 모델이 AWS Bedrock에 GA됨에 따라,
비정형 영상 데이터를 S3 내에서 직접 검색 가능한 지식 자산으로 전환하는 엔터프라이즈 아키텍처를 검증한다.

**핵심 명제:** 별도 벡터 DB나 미디어 서버 없이, 서버리스 환경(Lambda + S3 Vectors)만으로
대규모 영상 라이브러리를 의미 기반으로 검색하고 자연어로 답변할 수 있다.

---

## 2. 사용 기술 스택

| 서비스 | 역할 | 비고 |
|---|---|---|
| Amazon S3 | 원본 영상 저장소 | 입력 버킷 |
| AWS Bedrock — Marengo 3.0 | 영상/텍스트 임베딩 생성 | `twelvelabs.marengo-embed-3-0-v1:0` |
| AWS Bedrock — Pegasus 1.2 | 영상 구간 기반 자연어 답변 생성 | `twelvelabs.pegasus-1-2-v1:0` |
| Amazon S3 Vectors | 클립 임베딩 저장 및 유사도 검색 | 벡터 DB 대체 |
| AWS Lambda | 인덱싱 오케스트레이션 및 쿼리 처리 | 서버리스 |
| Amazon API Gateway | 사용자 쿼리 엔드포인트 | REST API |
| Amazon EventBridge / S3 Event | 인덱싱 파이프라인 트리거 | S3 PutObject 이벤트 |

---

## 3. 아키텍처

파이프라인은 **인덱싱**과 **쿼리** 두 개로 완전히 분리된다.

### 3-1. 인덱싱 파이프라인 (사전 처리)

```
[영상 업로드]
사용자/운영자 → s3://video-bucket/videos/conference.mp4 업로드

[임베딩 생성]
S3 PutObject 이벤트
    → Lambda (indexer)
        → Bedrock StartAsyncInvoke(Marengo 3.0)
            - inputType: video
            - mediaSource: s3://video-bucket/videos/conference.mp4
            - embeddingTypes: [visual, audio, transcription]
            - embeddingScope: clip          ← 클립 단위 임베딩
            - segmentation: dynamic         ← 샷 경계 기반 자동 분할
        → 결과 S3 저장: s3://output-bucket/embeddings/{jobId}.json

[벡터 저장]
output-bucket PutObject 이벤트
    → Lambda (vector-writer)
        → 임베딩 JSON 파싱 (클립별 시작/종료 타임스탬프 + 벡터)
        → S3 Vectors PutVectors
            - vector: float32[512]
            - metadata: { video_s3_uri, clip_start_sec, clip_end_sec, video_title, ... }
```

### 3-2. 쿼리 파이프라인 (실시간)

```
[사용자 질문]
사용자 → API Gateway → Lambda (query-handler)

[유사 클립 검색]
Lambda
    → Bedrock InvokeModel(Marengo 3.0, text)  ← 질문 텍스트 임베딩
    → S3 Vectors QueryVectors(topK=5)          ← 유사 클립 반환
        결과: [{ video_s3_uri, clip_start_sec, clip_end_sec, distance }, ...]

[자연어 답변 생성]
Lambda
    → Bedrock InvokeModel(Pegasus 1.2)
        - mediaSource: s3://video-bucket/videos/conference.mp4
        - inputPrompt: "{clip_start_sec}초 ~ {clip_end_sec}초 구간을 참고하여 질문에 답하라: {질문}"
    → 사용자에게 답변 반환
```

---

## 4. 핵심 설계 결정사항

### 4-1. Pegasus에 클립 구간 전달 방식

Pegasus API는 타임스탬프 파라미터를 지원하지 않는다. 두 가지 선택지:

| 방법 | 구현 복잡도 | 정확도 | MVP 적합성 |
|---|---|---|---|
| **A) 전체 영상 + 프롬프트에 타임스탬프 명시** | 낮음 | 중간 | **O (채택)** |
| B) MediaConvert로 클립 추출 후 Pegasus 전달 | 높음 | 높음 | X (2단계) |

MVP는 방법 A를 채택한다. 프롬프트 예시:
```
"아래 영상의 {start}초~{end}초 구간을 중점적으로 참고하여 다음 질문에 답하라: {질문}"
```

### 4-2. S3 Vectors 메타데이터 스키마

```json
{
  "key": "conf2025_keynote_clip_042",
  "data": { "float32": [0.12, -0.34, ...] },
  "metadata": {
    "video_s3_uri": "s3://video-bucket/videos/conf2025_keynote.mp4",
    "video_title": "AWS re:Invent 2025 Keynote",
    "clip_start_sec": 1240.5,
    "clip_end_sec": 1265.0,
    "embedding_type": "visual",
    "indexed_at": "2025-12-10T09:00:00Z"
  }
}
```

### 4-3. 리전 설정

Marengo 3.0, Pegasus 1.2, S3 Vectors, 입력 S3 버킷을 모두 동일 리전으로 맞춘다.
→ **us-east-1** (N. Virginia) 채택: 모든 서비스 지원 확인됨.

### 4-4. 임베딩 타입 선택

Marengo 3.0은 `visual`, `audio`, `transcription` 세 가지 임베딩을 제공한다.

- MVP: `visual` 단독 사용 (구현 단순화)
- 2단계: `transcription` 병렬 저장 및 복합 검색 실험

---

## 5. 구현 단계

### Phase 1 — 인덱싱 파이프라인 (핵심 검증)

**목표:** 영상 1개를 S3에 업로드하면 S3 Vectors에 클립 임베딩이 저장되는 것을 확인한다.

- [ ] S3 버킷 2개 생성 (video-bucket, output-bucket)
- [ ] S3 Vectors 벡터 버킷 및 인덱스 생성 (차원: 512)
- [ ] Lambda (indexer): S3 이벤트 → Marengo StartAsyncInvoke 호출
- [ ] Lambda (vector-writer): 임베딩 JSON 파싱 → S3 Vectors PutVectors
- [ ] 검증: S3 Vectors에 벡터 저장 확인 (ListVectors)

**검증 기준:** `conf_sample.mp4` 업로드 시 S3 Vectors에 N개 클립 벡터가 생성된다.

### Phase 2 — 쿼리 파이프라인 (검색 검증)

**목표:** 텍스트 질문으로 관련 클립을 찾는다.

- [ ] Lambda (query-handler): 텍스트 → Marengo 텍스트 임베딩 → S3 Vectors QueryVectors
- [ ] 결과 반환: 관련 클립의 영상 URI + 타임스탬프
- [ ] 검증: "쿠버네티스 보안"으로 검색 → 해당 발표 구간 클립이 Top-3에 포함된다.

**검증 기준:** 의미적으로 관련 있는 클립이 Top-K 결과에 일관되게 포함된다.

### Phase 3 — 답변 생성 (RAG 완성)

**목표:** 검색된 클립 구간을 Pegasus로 요약/답변한다.

- [ ] Lambda (query-handler)에 Pegasus 호출 추가
- [ ] 프롬프트 템플릿 작성 (타임스탬프 주입)
- [ ] API Gateway 연결 및 엔드포인트 노출
- [ ] 검증: 자연어 질문 → 자연어 답변 E2E 동작 확인

**검증 기준:** "발표자가 제로트러스트에 대해 언급한 부분을 요약해줘" → 해당 구간 내용을 기반으로 한 답변이 생성된다.

### Phase 4 — 정리 및 문서화

- [ ] 비용 분석 (영상 n분당 임베딩 비용, 쿼리당 비용)
- [ ] 아키텍처 다이어그램 작성
- [ ] 한계 및 개선 방향 정리

---

## 6. 미검증 사항 (구현 중 확인 필요)

| 항목 | 확인 방법 |
|---|---|
| Marengo 3.0 클립 출력 JSON에 타임스탬프 포함 여부 | Phase 1 실행 후 출력 파일 직접 확인 |
| `dynamic` 세그멘테이션의 실제 클립 분할 품질 | 샘플 영상으로 클립 수/길이 측정 |
| Pegasus 응답 시간 (1시간 영상 기준) | Lambda 타임아웃(15분) 내 완료 여부 |
| S3 Vectors QueryVectors 레이턴시 (cold start 포함) | Phase 2 실측 |

---

## 7. 디렉토리 구조 (예정)

```
video-rag-on-aws-bedrock/
├── docs/
│   └── plan.md                  # 이 문서
├── infra/
│   └── setup.sh                 # 버킷/인덱스 생성 스크립트
├── lambda/
│   ├── indexer/                 # S3 이벤트 → Marengo 호출
│   │   └── handler.py
│   ├── vector_writer/           # 임베딩 JSON → S3 Vectors
│   │   └── handler.py
│   └── query_handler/           # 쿼리 처리 + Pegasus 호출
│       └── handler.py
├── tests/
│   └── test_query.py            # E2E 검증 스크립트
└── CLAUDE.md
```

---

## 8. 범위 외 (이번 검증에서 제외)

- 인증/인가 (Cognito, IAM Identity Center)
- 멀티 테넌시
- 영상 전처리 (해상도 변환, 포맷 통일)
- CI/CD 파이프라인
- MediaConvert 기반 클립 추출 (Phase 2 이후 검토)
