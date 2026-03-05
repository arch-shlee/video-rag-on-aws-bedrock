import json
import os
import boto3

bedrock = boto3.client('bedrock', region_name='us-east-1')


def lambda_handler(event, context):
    output_bucket = os.environ['OUTPUT_BUCKET']
    output_prefix = os.environ['OUTPUT_PREFIX']

    for record in event['Records']:
        bucket = record['s3']['bucket']['name']
        key = record['s3']['object']['key']
        video_s3_uri = f's3://{bucket}/{key}'

        video_title = key.split('/')[-1].rsplit('.', 1)[0]
        output_s3_uri = f's3://{output_bucket}/{output_prefix}{video_title}.json'

        response = bedrock.start_async_invoke(
            modelId='twelvelabs.marengo-embed-3-0-v1:0',
            modelInput={
                'inputType': 'video',
                'mediaSource': {'s3Location': {'uri': video_s3_uri}},
                'embeddingTypes': ['visual'],
                'embeddingScope': 'clip',
                'segmentation': 'dynamic',
            },
            outputDataConfig={
                's3OutputDataConfig': {'s3Uri': output_s3_uri}
            },
        )

        job_arn = response['invocationArn']
        print(json.dumps({'video': video_s3_uri, 'jobArn': job_arn, 'output': output_s3_uri}))

    return {'statusCode': 200}
