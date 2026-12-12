import { main } from '../../qualification/stage-inputs.mjs';
const [cook, host] = process.argv.splice(2, 2);
main({ cook, host, verifyBun() {} });
