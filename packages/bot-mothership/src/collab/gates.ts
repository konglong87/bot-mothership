/**
 * 通用的「检查规则」接口：一串检查按顺序跑，遇到第一个不满足的就停下，返回失败的代码和原因。
 * 核心不规定检查什么（合并前要不要审核通过、要不要某人批准……由业务决定）；
 * examples/git-merge 用它拼出一条「合并前检查链」，可以当写法参考。
 */
export interface GateFailure<Extra extends object = Record<string, unknown>> {
  /** 机器可读的代码，例如 NOT_AUTHORIZED。 */
  code: string
  /** 给人看的原因。 */
  reason: string
  /** 失败时要一起记录的附加信息。 */
  extra?: Extra
}

/** 一个检查：通过返回 undefined，不通过返回失败信息。可以读写 input（检查之间传递查到的东西）。 */
export type Gate<Input, Extra extends object = Record<string, unknown>> = (input: Input) => Promise<GateFailure<Extra> | undefined> | GateFailure<Extra> | undefined

/** 按顺序跑检查，返回第一个失败；全通过返回 undefined。 */
export async function runGates<Input, Extra extends object = Record<string, unknown>>(gates: readonly Gate<Input, Extra>[], input: Input): Promise<GateFailure<Extra> | undefined> {
  for (const gate of gates) {
    const failure = await gate(input)
    if (failure) return failure
  }
  return undefined
}
