import * as cdk from 'aws-cdk-lib';
import * as s3 from 'aws-cdk-lib/aws-s3';
import * as s3n from 'aws-cdk-lib/aws-s3-notifications';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as apigateway from 'aws-cdk-lib/aws-apigateway';
import { Construct } from 'constructs';

export class VideoRagStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props?: cdk.StackProps) {
    super(scope, id, props);

    // ── Storage ───────────────────────────────────────────────────
    const videoBucket = new s3.Bucket(this, 'VideoBucket', {
      bucketName: `video-rag-videos-${this.account}`,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
      autoDeleteObjects: true,
    });

    const outputBucket = new s3.Bucket(this, 'OutputBucket', {
      bucketName: `video-rag-output-${this.account}`,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
      autoDeleteObjects: true,
    });

    // S3 Vectors — CDK L1 (L2 미지원)
    const vectorBucketName = `video-rag-vectors-${this.account}`;
    const vectorBucket = new cdk.CfnResource(this, 'VectorBucket', {
      type: 'AWS::S3Vectors::VectorBucket',
      properties: { VectorBucketName: vectorBucketName },
    });

    const vectorIndex = new cdk.CfnResource(this, 'VectorIndex', {
      type: 'AWS::S3Vectors::Index',
      properties: {
        VectorBucketName: vectorBucketName,
        IndexName: 'clip-index',
        DataType: 'float32',
        Dimension: 512,
        DistanceMetric: 'cosine',
      },
    });
    vectorIndex.addDependency(vectorBucket);

    const vectorBucketArn = `arn:aws:s3vectors:${this.region}:${this.account}:bucket/${vectorBucketName}`;
    const vectorIndexArn = `${vectorBucketArn}/index/clip-index`;

    // ── indexer Lambda ────────────────────────────────────────────
    const indexerFn = new lambda.Function(this, 'IndexerFn', {
      functionName: 'video-rag-indexer',
      runtime: lambda.Runtime.PYTHON_3_13,
      handler: 'handler.lambda_handler',
      code: lambda.Code.fromAsset('../lambda/indexer'),
      timeout: cdk.Duration.minutes(1),
      memorySize: 256,
      environment: {
        OUTPUT_BUCKET: outputBucket.bucketName,
        OUTPUT_PREFIX: 'embeddings/',
      },
    });

    indexerFn.addToRolePolicy(new iam.PolicyStatement({
      actions: ['bedrock:StartAsyncInvoke'],
      resources: ['*'],
    }));
    videoBucket.grantRead(indexerFn);
    outputBucket.grantWrite(indexerFn);

    videoBucket.addEventNotification(
      s3.EventType.OBJECT_CREATED,
      new s3n.LambdaDestination(indexerFn),
      { suffix: '.mp4' },
    );

    // ── vector-writer Lambda ──────────────────────────────────────
    const vectorWriterFn = new lambda.Function(this, 'VectorWriterFn', {
      functionName: 'video-rag-vector-writer',
      runtime: lambda.Runtime.PYTHON_3_13,
      handler: 'handler.lambda_handler',
      code: lambda.Code.fromAsset('../lambda/vector_writer'),
      timeout: cdk.Duration.minutes(5),
      memorySize: 512,
      environment: {
        VECTOR_BUCKET_NAME: vectorBucketName,
        VECTOR_INDEX_NAME: 'clip-index',
        VIDEO_BUCKET: videoBucket.bucketName,
      },
    });

    vectorWriterFn.addToRolePolicy(new iam.PolicyStatement({
      actions: ['s3vectors:PutVectors'],
      resources: [vectorBucketArn, vectorIndexArn],
    }));
    outputBucket.grantRead(vectorWriterFn);

    outputBucket.addEventNotification(
      s3.EventType.OBJECT_CREATED,
      new s3n.LambdaDestination(vectorWriterFn),
      { prefix: 'embeddings/', suffix: 'output.json' },
    );

    // ── query-handler Lambda ──────────────────────────────────────
    const queryHandlerFn = new lambda.Function(this, 'QueryHandlerFn', {
      functionName: 'video-rag-query-handler',
      runtime: lambda.Runtime.PYTHON_3_13,
      handler: 'handler.lambda_handler',
      code: lambda.Code.fromAsset('../lambda/query_handler'),
      timeout: cdk.Duration.minutes(15),
      memorySize: 512,
      environment: {
        VECTOR_BUCKET_NAME: vectorBucketName,
        VECTOR_INDEX_NAME: 'clip-index',
        VIDEO_BUCKET: videoBucket.bucketName,
        TOP_K: '5',
      },
    });

    queryHandlerFn.addToRolePolicy(new iam.PolicyStatement({
      actions: ['bedrock:InvokeModel'],
      resources: ['*'],
    }));
    queryHandlerFn.addToRolePolicy(new iam.PolicyStatement({
      actions: ['s3vectors:QueryVectors'],
      resources: [vectorBucketArn, vectorIndexArn],
    }));
    videoBucket.grantRead(queryHandlerFn);

    // ── API Gateway ───────────────────────────────────────────────
    const api = new apigateway.RestApi(this, 'VideoRagApi', {
      restApiName: 'video-rag-api',
      defaultCorsPreflightOptions: {
        allowOrigins: apigateway.Cors.ALL_ORIGINS,
      },
    });

    api.root
      .addResource('query')
      .addMethod('POST', new apigateway.LambdaIntegration(queryHandlerFn));

    // ── Outputs ───────────────────────────────────────────────────
    new cdk.CfnOutput(this, 'VideoBucketName', { value: videoBucket.bucketName });
    new cdk.CfnOutput(this, 'OutputBucketName', { value: outputBucket.bucketName });
    new cdk.CfnOutput(this, 'VectorBucketName', { value: vectorBucketName });
    new cdk.CfnOutput(this, 'ApiEndpoint', { value: api.url });
  }
}
