import * as docker from './docker';
import * as modal from './modal';

const backends = { docker, modal };

function getBackend() {
  const name = process.env.EXECUTION_BACKEND || 'docker';
  if (name !== 'docker' && name !== 'modal') {
    throw new Error(`EXECUTION_BACKEND must be docker or modal: ${name}`);
  }
  if (name === 'modal' && !(process.env.MODAL_TOKEN_ID && process.env.MODAL_TOKEN_SECRET)) {
    throw new Error('MODAL_TOKEN_ID and MODAL_TOKEN_SECRET are required to use Modal');
  }
  return name;
}

/** プログラムを実行する場所。提出、コードテスト、チェッカーのすべてに使う */
export const executionBackend = getBackend();

export const { runCode, runAllTestCases, runJudgeScript, prepareImage } =
  backends[executionBackend];
