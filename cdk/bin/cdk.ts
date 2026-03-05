#!/usr/bin/env node
import * as cdk from 'aws-cdk-lib';
import { VideoRagStack } from '../lib/video-rag-stack';

const app = new cdk.App();
new VideoRagStack(app, 'VideoRagStack', {
  env: { account: process.env.CDK_DEFAULT_ACCOUNT, region: 'us-east-1' },
});
