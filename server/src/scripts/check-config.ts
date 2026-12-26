import { env } from '../common/env.js';
import { fieldEncryption } from '../common/field-encryption-config.js';

fieldEncryption();
console.log('Server runtime configuration is valid', {
  nodeEnv: env.nodeEnv,
  host: env.host,
  port: env.port,
});
