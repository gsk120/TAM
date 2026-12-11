import 'dotenv/config';
import { createExcelUploadToken, listExcelUploadTokens, openExcelUploadOperatorDatabase, revokeExcelUploadToken } from './db.js';
import { generateUploadToken, hashUploadToken } from './excel-upload-token.js';

async function main([command, userId, hash, ...extra]) {
  const validArguments = !extra.length && userId?.trim() && (
    (['issue', 'list'].includes(command) && hash === undefined) ||
    (command === 'revoke' && /^[0-9a-f]{64}$/.test(hash || ''))
  );
  if (!validArguments) {
    console.error('사용법: node server/excel-upload-operator.js issue|list <user_id>');
    console.error('        node server/excel-upload-operator.js revoke <user_id> <token_hash>');
    process.exitCode = 1;
    return;
  }

  const pool = openExcelUploadOperatorDatabase(process.env.DATABASE_URL);
  try {
    if (command === 'issue') {
      const token = generateUploadToken();
      if (!await createExcelUploadToken(userId, hashUploadToken(token), pool)) {
        console.error('지정한 TAM 계정을 찾을 수 없습니다.');
        process.exitCode = 1;
        return;
      }
      console.log(token);
    } else if (command === 'list') {
      console.log(JSON.stringify(await listExcelUploadTokens(userId, pool), null, 2));
    } else if (await revokeExcelUploadToken(userId, hash, pool)) {
      console.log('엑셀 업로드 토큰을 폐기했습니다.');
    } else {
      console.error('지정한 계정의 토큰을 찾을 수 없습니다.');
      process.exitCode = 1;
    }
  } finally {
    await pool.end();
  }
}

main(process.argv.slice(2)).catch(error => {
  if (error.message === 'DATABASE_URL_REQUIRED') console.error('DATABASE_URL을 설정하세요.');
  else if (error.code === '42P01') console.error('Supabase에 엑셀 업로드 SQL을 먼저 적용하세요.');
  else console.error('엑셀 업로드 토큰 작업에 실패했습니다.');
  process.exitCode = 1;
});
