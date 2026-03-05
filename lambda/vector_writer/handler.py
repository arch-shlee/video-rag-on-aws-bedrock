import json
import os
import boto3

s3 = boto3.client('s3')
s3vectors = boto3.client('s3vectors', region_name='us-east-1')


def lambda_handler(event, context):
    vector_bucket_name = os.environ['VECTOR_BUCKET_NAME']
    index_name = os.environ['VECTOR_INDEX_NAME']
    video_bucket = os.environ['VIDEO_BUCKET']

    for record in event['Records']:
        bucket = record['s3']['bucket']['name']
        key = record['s3']['object']['key']

        obj = s3.get_object(Bucket=bucket, Key=key)
        embedding_result = json.loads(obj['Body'].read())

        # Marengo 출력 스키마 확인 후 파싱 (미검증 — Phase 1 실행 시 조정)
        # 예상 구조: { "embeddings": [{ "start_offset_sec": 0, "end_offset_sec": 10, "embedding": { "float": [...] } }] }
        video_title = key.split('/')[-1].rsplit('.', 1)[0]
        video_s3_uri = f's3://{video_bucket}/videos/{video_title}.mp4'

        clips = embedding_result.get('embeddings', [])
        vectors = []
        for idx, clip in enumerate(clips):
            start_sec = clip.get('start_offset_sec', 0)
            end_sec = clip.get('end_offset_sec', 0)
            float_vec = clip['embedding']['float']

            vectors.append({
                'key': f'{video_title}_clip_{idx:04d}',
                'data': {'float32': float_vec},
                'metadata': {
                    'video_s3_uri': video_s3_uri,
                    'video_title': video_title,
                    'clip_start_sec': start_sec,
                    'clip_end_sec': end_sec,
                    'embedding_type': 'visual',
                },
            })

        if vectors:
            s3vectors.put_vectors(
                vectorBucketName=vector_bucket_name,
                indexName=index_name,
                vectors=vectors,
            )
            print(json.dumps({'video': video_title, 'vectorsWritten': len(vectors)}))

    return {'statusCode': 200}
