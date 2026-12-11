import { createHash, randomBytes } from 'node:crypto';

export const uploadTokenPattern = /^tam_up_[0-9a-f]{64}$/;
export const hashUploadToken = token => createHash('sha256').update(token).digest('hex');
export const generateUploadToken = () => 'tam_up_' + randomBytes(32).toString('hex');
