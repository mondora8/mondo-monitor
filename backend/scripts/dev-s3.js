// Local stand-in for S3, for development only. Files go to backend/.s3data.
import S3rver from 's3rver';
import { fileURLToPath } from 'node:url';
const directory = fileURLToPath(new URL('../.s3data', import.meta.url));
await new S3rver({ port: 4568, address: '0.0.0.0', silent: true, directory, configureBuckets: [{ name: 'mondo-media' }] }).run();
console.log('Local S3 on http://localhost:4568, bucket mondo-media, keys S3RVER / S3RVER');
