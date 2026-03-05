import json
import os
import boto3

bedrock_runtime = boto3.client('bedrock-runtime', region_name='us-east-1')
s3vectors = boto3.client('s3vectors', region_name='us-east-1')


def lambda_handler(event, context):
    body = json.loads(event.get('body', '{}'))
    question = body.get('question', '').strip()
    if not question:
        return {'statusCode': 400, 'body': json.dumps({'error': 'question is required'})}

    vector_bucket_name = os.environ['VECTOR_BUCKET_NAME']
    index_name = os.environ['VECTOR_INDEX_NAME']
    video_bucket = os.environ['VIDEO_BUCKET']
    top_k = int(os.environ.get('TOP_K', '5'))

    # 1. 질문 텍스트 → Marengo 텍스트 임베딩
    embed_response = bedrock_runtime.invoke_model(
        modelId='twelvelabs.marengo-embed-3-0-v1:0',
        body=json.dumps({
            'inputType': 'text',
            'inputs': [{'text': question}],
            'embeddingTypes': ['text'],
        }),
    )
    embed_result = json.loads(embed_response['body'].read())
    # 예상 구조 — Phase 2 실행 시 실측 후 조정
    query_vector = embed_result['embeddings'][0]['embedding']['float']

    # 2. S3 Vectors 유사 클립 검색
    search_response = s3vectors.query_vectors(
        vectorBucketName=vector_bucket_name,
        indexName=index_name,
        queryVector={'float32': query_vector},
        topK=top_k,
        returnMetadata=True,
    )
    clips = search_response.get('vectors', [])

    if not clips:
        return {'statusCode': 200, 'body': json.dumps({'answer': '관련 영상 클립을 찾지 못했습니다.', 'clips': []})}

    # 3. 가장 유사한 클립으로 Pegasus 답변 생성 (top-1 사용)
    top_clip = clips[0]['metadata']
    video_s3_uri = top_clip['video_s3_uri']
    start_sec = top_clip['clip_start_sec']
    end_sec = top_clip['clip_end_sec']

    prompt = (
        f"아래 영상의 {start_sec}초~{end_sec}초 구간을 중점적으로 참고하여 "
        f"다음 질문에 답하라: {question}"
    )

    pegasus_response = bedrock_runtime.invoke_model(
        modelId='twelvelabs.pegasus-1-2-v1:0',
        body=json.dumps({
            'mediaSource': {'s3Location': {'uri': video_s3_uri}},
            'inputPrompt': prompt,
        }),
    )
    pegasus_result = json.loads(pegasus_response['body'].read())
    answer = pegasus_result.get('answer', '')

    return {
        'statusCode': 200,
        'body': json.dumps({
            'answer': answer,
            'clips': [
                {
                    'video_s3_uri': c['metadata']['video_s3_uri'],
                    'clip_start_sec': c['metadata']['clip_start_sec'],
                    'clip_end_sec': c['metadata']['clip_end_sec'],
                    'score': c.get('distance'),
                }
                for c in clips
            ],
        }, ensure_ascii=False),
    }
