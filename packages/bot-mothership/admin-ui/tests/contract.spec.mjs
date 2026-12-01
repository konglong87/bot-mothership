// @vitest-environment node
import * as vt from 'vitest'
import { startFakeAdmin } from '../dev/fake-admin.mjs'
import { describeAdminContract } from './contract.mjs'

// 假接口必须满足约定；第二段真接口也用同一个 describeAdminContract 去跑。
describeAdminContract(vt, '假接口（dev/fake-admin.mjs）', async () => {
  const fake = await startFakeAdmin()
  return { base: fake.url, token: fake.token, adminName: fake.adminName, close: () => fake.close() }
})
