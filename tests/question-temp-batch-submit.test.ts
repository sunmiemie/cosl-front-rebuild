// @vitest-environment node
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { describe, expect, it, vi } from "vitest"
import { ref } from "vue"
import ts from "typescript"
import { ReportCheck } from "@/utils/report"

const page = readFileSync(resolve(__dirname, "../src/views/testmanage/Questionlist/index.vue"), "utf8")
const script = page.match(/<script[^>]*>([\s\S]*?)<\/script>/)![1]
const ast = ts.createSourceFile("question.ts", script, ts.ScriptTarget.Latest, true)
const names = new Set([
  "hasProperty",
  "questionPass",
  "questionError",
  "questionDevPass",
  "questionDevError",
  "handleOperate"
])
const statements = ast.statements.filter(
  (node) =>
    ts.isVariableStatement(node) &&
    node.declarationList.declarations.some((declaration) => names.has(declaration.name.getText(ast)))
)
expect(statements).toHaveLength(names.size)
const compiled = ts.transpileModule(statements.map((node) => node.getText(ast)).join("\n"), {
  compilerOptions: { target: ts.ScriptTarget.ES2022 }
}).outputText

type Finding = { desc: string; url: string[] }
type Step = { id: number; name: string; pass: number; question?: Finding; error?: Finding }
const finding = (kind: string, id: number): Finding => ({ desc: `合成${kind}${id}`, url: [`synthetic:${kind}-${id}`] })
const makeStep = (id: number, pass = 3): Step => ({
  id,
  name: `步骤${id}`,
  pass,
  question: finding("疑问", id),
  ...(pass === 4 ? { error: finding("缺陷", id) } : {})
})

async function submit(steps: Step[], decisions: boolean[], production = false) {
  const neighbor = { id: 99, name: "无需处理的步骤", pass: 1 }
  const original = {
    json: production
      ? { xray: { total: { stepList: [...steps, neighbor], questionList: steps } } }
      : { tempTest: [...steps, neighbor] }
  }
  const before = structuredClone(original)
  const questionList = ref(
    steps.map((step, index) => ({
      ...structuredClone(step),
      type: "xray",
      position: "total",
      continue: decisions[index]
    }))
  )
  const reportJson = ref(production ? structuredClone(original) : {})
  const checkTempReportDataApi = vi.fn(async () => ({ data: original }))
  const checkTempReportPassApi = vi.fn(async (_data: FormData) => ({ msg: "success" }))
  const checkReportPassApi = vi.fn(async (_data: FormData) => ({ msg: "success" }))
  const confirmQuestionReportSync = vi.fn(async () => true)
  const getTableData = vi.fn()
  const updateLoading = ref(false)
  const operatorDialog = ref(true)
  const dependencies = {
    questionList,
    reportJson,
    prodOrTemp: ref(production ? 0 : 1),
    currentReportId: ref(42),
    userStore: { userid: 7 },
    updateLoading,
    loading: ref(false),
    operatorDialog,
    ElMessageBox: { confirm: vi.fn(async () => {}) },
    checkTempReportDataApi,
    checkTempReportPassApi,
    checkReportPassApi,
    confirmQuestionReportSync,
    getTableData,
    ReportCheck,
    Blob,
    FormData
  }
  // 执行页面的真实提交及处理函数，只替换接口；读取实际上传 Blob，不连接服务。
  new Function(...Object.keys(dependencies), `${compiled}\nreturn handleOperate`)(...Object.values(dependencies))()
  await vi.waitFor(() => expect(getTableData).toHaveBeenCalledOnce())
  const upload = production ? checkReportPassApi : checkTempReportPassApi
  expect(upload).toHaveBeenCalledOnce()
  expect(production ? checkTempReportPassApi : checkReportPassApi).not.toHaveBeenCalled()
  expect(checkTempReportDataApi).toHaveBeenCalledTimes(production ? 0 : 1)
  if (!production) expect(checkTempReportDataApi).toHaveBeenCalledWith({ id: 42 })
  expect(confirmQuestionReportSync).toHaveBeenCalledTimes(production ? 1 : 0)
  expect(updateLoading.value).toBe(false)
  expect(operatorDialog.value).toBe(false)
  expect(original).toEqual(before)
  const payload = upload.mock.calls[0][0]
  expect(payload.get("id")).toBe("42")
  expect(payload.get("userId")).toBe("7")
  expect(payload.get("mode")).toBe("question")
  const file = payload.get("file") as File
  expect(file.name).toBe("data.json")
  expect(file.type).toBe("application/json")
  return { saved: JSON.parse(await file.text()), status: payload.get("status"), questionList, neighbor }
}

describe("临时疑问工单批量直接处理", () => {
  it.each([
    { label: "两项通过", decisions: [true, true] },
    { label: "通过后转缺陷", decisions: [true, false] },
    { label: "缺陷后通过", decisions: [false, true] },
    { label: "两项转缺陷", decisions: [false, false] },
    { label: "三项通过", decisions: [true, true, true] },
    { label: "单项通过对照", decisions: [true] }
  ])("$label 时逐项处理后上传", async ({ decisions }) => {
    const steps = decisions.map((_, index) => makeStep(index + 1))
    const { saved, status, questionList, neighbor } = await submit(steps, decisions)
    const expected = steps.map(({ question, ...step }, index) => ({
      ...step,
      pass: decisions[index] ? 1 : 2,
      ...(!decisions[index] ? { error: question } : {})
    }))
    expect(saved.json.tempTest).toEqual([...expected, neighbor])
    expect(questionList.value).toEqual([])
    expect(status).toBe(decisions.every(Boolean) ? "2" : "3")
  })

  it("已有缺陷的两项仍逐项处理并保留原缺陷和疑问证据", async () => {
    const steps = [makeStep(1, 4), makeStep(2, 4)]
    const { saved, status, questionList, neighbor } = await submit(steps, [true, false])
    expect(saved.json.tempTest).toEqual([
      { id: 1, name: "步骤1", pass: 2, error: steps[0].error },
      {
        id: 2,
        name: "步骤2",
        pass: 2,
        error: {
          desc: `${steps[1].error!.desc}\n${steps[1].question!.desc}`,
          url: [...steps[1].error!.url, ...steps[1].question!.url]
        }
      },
      neighbor
    ])
    expect(questionList.value).toEqual([])
    expect(status).toBe("3")
  })

  it("正式报告仍通过原审核接口处理全部选择并保留其他步骤", async () => {
    const steps = [makeStep(1), makeStep(2)]
    const { saved, status, neighbor } = await submit(steps, [true, false], true)
    expect(saved.json.xray.total.stepList.map(({ id, pass }) => ({ id, pass }))).toEqual([
      { id: 1, pass: 1 },
      { id: 2, pass: 2 },
      { id: neighbor.id, pass: neighbor.pass }
    ])
    expect(saved.json.xray.total).not.toHaveProperty("questionList")
    expect(saved.json.xray.total.errorList).toEqual([{ id: 2, name: "步骤2", pass: 3, error: steps[1].question }])
    expect(status).toBe("3")
  })
})
