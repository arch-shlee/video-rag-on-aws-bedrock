# Video RAG on AWS Bedrock

별도 벡터 DB나 미디어 서버 없이, **Lambda + S3 Vectors**만으로 영상 라이브러리를 의미 기반으로 검색하고 자연어로 답변하는 서버리스 아키텍처 검증 프로젝트입니다.

## 아키텍처

![Architecture](docs/architecture.png)

## 사용 기술

| 서비스 | 역할 |
|---|---|
| Amazon S3 | 원본 영상 및 임베딩 결과 저장 |
| AWS Bedrock — Marengo 3.0 | 영상/텍스트 임베딩 생성 (512차원) |
| AWS Bedrock — Pegasus 1.2 | 영상 구간 기반 자연어 답변 생성 |
| Amazon S3 Vectors | 클립 임베딩 저장 및 유사도 검색 |
| AWS Lambda | 인덱싱 오케스트레이션 및 쿼리 처리 |
| Amazon API Gateway | 사용자 쿼리 엔드포인트 |

## 파이프라인

### 인덱싱 (사전 처리)

```
영상 업로드 (S3)
  → Lambda indexer
    → Bedrock StartAsyncInvoke (Marengo 3.0)
      → 클립별 임베딩 JSON (S3 output-bucket)
        → Lambda vector-writer
          → S3 Vectors PutVectors
```

### 쿼리 (실시간)

```
자연어 질문 (API Gateway)
  → Lambda query-handler
    → Bedrock InvokeModel (Marengo 3.0, 텍스트 임베딩)
      → S3 Vectors QueryVectors (top-K 클립 검색)
        → Bedrock InvokeModel (Pegasus 1.2, 자연어 답변)
          → 답변 반환
```

## 제약 사항

- Marengo 3.0 입력 제한: 영상 **최대 6GB / 4시간**
- 리전: **us-east-1** (Marengo, Pegasus, S3 Vectors 모두 지원)

## 프로젝트 구조

```
video-rag-on-aws-bedrock/
├── cdk/                        # CDK 인프라 (TypeScript)
│   ├── bin/cdk.ts
│   └── lib/video-rag-stack.ts
├── lambda/                     # Lambda 핸들러 (Python)
│   ├── indexer/handler.py      # S3 이벤트 → Marengo 비동기 호출
│   ├── vector_writer/handler.py # 임베딩 JSON → S3 Vectors
│   └── query_handler/handler.py # 쿼리 처리 + Pegasus 답변
└── docs/
    ├── plan.md
    └── architecture.png
```

## 배포

```bash
cd cdk
cdk bootstrap aws://ACCOUNT_ID/us-east-1
cdk deploy
```

## 테스트

```bash
# 1. 영상 업로드 (6GB 이하)
aws s3 cp sample.mp4 s3://video-rag-videos-ACCOUNT_ID/videos/sample.mp4 --region us-east-1

# 2. 인덱싱 로그 확인
aws logs tail /aws/lambda/video-rag-indexer --follow --region us-east-1

# 3. 쿼리
curl -X POST https://{API_ID}.execute-api.us-east-1.amazonaws.com/prod/query \
  -H "Content-Type: application/json" \
  -d '{"question": "발표에서 언급된 핵심 내용은?"}'
```
