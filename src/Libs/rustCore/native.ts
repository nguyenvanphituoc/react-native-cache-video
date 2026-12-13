import { isPlainObject, parseJson } from './guards';
import { coreError, fromNative, type CoreError } from './errors';

// - MARK: Calls that reach the core, with typed answers
export async function nativeAnswer(
  call: () => Promise<string>
): Promise<Record<string, unknown>> {
  let text: string;
  try {
    text = await call();
  } catch (error) {
    throw fromNative(error);
  }
  const answer = parseJson(text);
  if (!isPlainObject(answer) || typeof answer.code !== 'number') {
    throw coreError(
      'CORE_REFUSED',
      'the Rust core gave an answer that is not understood'
    );
  }
  return answer;
}

export function refusal(answer: Record<string, unknown>): CoreError {
  const name = typeof answer.error === 'string' ? answer.error : 'refused';
  const field = typeof answer.field === 'string' ? answer.field : undefined;
  const reason = typeof answer.reason === 'string' ? `: ${answer.reason}` : '';
  return coreError(
    'CORE_REFUSED',
    `the Rust core refused${field ? ` ${field}` : ''} (${name})${reason}`,
    field === undefined ? {} : { field }
  );
}
