import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { shallowMount, type VueWrapper } from "@vue/test-utils"
import ElementPlus from "element-plus"
import HighTemperaturePressureOrder from "@/views/testmanage/testorder/components/HighTemperaturePressureOrder.vue"

const { createOrder, publishOrder } = vi.hoisted(() => ({ createOrder: vi.fn(), publishOrder: vi.fn() }))
vi.mock("@/api/high-temp-pressure", () => ({
  createHighTempPressureOrderApi: createOrder,
  publishHighTempPressureOrderApi: publishOrder,
  getHighTempPressureOrderListApi: async () => ({ code: 0, data: { list: [], total: 0 } }),
  getHighTempPressureOrderDetailApi: async (id: number) => ({ code: 0, data: { id } }),
  deleteHighTempPressureOrderApi: vi.fn()
}))
vi.mock("@/api/device-instance", () => ({ getDeviceInstanceListApi: async () => ({ data: [] }) }))
vi.mock("@/api/signature", () => ({ getMySignatureApi: async () => ({ data: { hasSignature: false } }) }))
vi.mock("@/store/modules/task-center", () => ({ useTaskCenterStoreHook: () => ({ refresh: vi.fn() }) }))
vi.mock("vue-router", () => ({ useRoute: () => ({ query: {}, fullPath: "" }) }))

describe("高温高压井工单的当地日期", () => {
  let wrapper: VueWrapper
  const state = () => (wrapper.vm as any).$.setupState
  // 用当地时间构造跨年边界，东西时区均应按本地日历切换日期。
  const beforeMidnight = new Date(2026, 11, 31, 23, 59)
  const afterMidnight = new Date(2027, 0, 1, 0, 1)

  beforeEach(() => {
    vi.clearAllMocks()
    vi.useFakeTimers({ toFake: ["Date"] })
    vi.setSystemTime(beforeMidnight)
    createOrder.mockResolvedValue({ code: 0 })
    publishOrder.mockResolvedValue({ code: 0 })
    wrapper = shallowMount(HighTemperaturePressureOrder, { global: { plugins: [ElementPlus] } })
  })

  afterEach(() => {
    wrapper.unmount()
    vi.useRealTimers()
  })

  it("跨年重新新增时申请日期、测试日期和两个编号同步切换到新的一天", () => {
    const page = state()
    page.showCreateDialog()
    expect(page.createForm).toMatchObject({
      application_date: "2026-12-31",
      test_date: "2026-12-31",
      table_no: expect.stringMatching(/^HTP-20261231-\d{3}$/),
      task_number: expect.stringMatching(/^HTP-TASK-20261231-\d{3}$/)
    })
    page.createDialogVisible = false
    vi.setSystemTime(afterMidnight)
    page.showCreateDialog()
    expect(page.createForm).toMatchObject({
      application_date: "2027-01-01",
      test_date: "2027-01-01",
      table_no: expect.stringMatching(/^HTP-20270101-\d{3}$/),
      task_number: expect.stringMatching(/^HTP-TASK-20270101-\d{3}$/)
    })
  })

  it("手选申请日期后提交时保留所选日期，并沿用为测试日期", async () => {
    const page = state()
    page.showCreateDialog()
    Object.assign(page.createForm, {
      applicant: "申请人",
      applicant_phone: "123456",
      test_application_unit: "申请单位",
      test_application_unit_manager: "负责人",
      project_name: "试验项目",
      client: "委托人",
      planned_time: "2027-01-08 10:30:00",
      test_type: "高压测试",
      test_container: "250容器",
      target_temp: "常温",
      online_test: false,
      use_device: "模拟设备",
      equipment_list: "清单",
      application_date: "2027-01-07"
    })
    Object.assign(page.instrumentFormList[0], { instrument_name: "仪器", instrument_sn: "SN-1" })
    page.createFormRef = { validate: (callback: (valid: boolean) => Promise<void>) => callback(true) }
    await page.handleCreate()
    expect(createOrder).toHaveBeenCalledWith(
      expect.objectContaining({ application_date: "2027-01-07", test_date: "2027-01-07" })
    )
  })

  it("跨午夜重开发布弹窗时刷新只读确认日期并按显示值提交", async () => {
    const page = state()
    await page.showPublishDialog({ id: 1 })
    expect(page.publishConfirmDate).toBe("2026-12-31")
    page.publishDialogVisible = false
    page.resetPublishDialog()
    vi.setSystemTime(afterMidnight)
    await page.showPublishDialog({ id: 2 })
    expect(page.publishConfirmDate).toBe("2027-01-01")
    page.publishTestNumber = "TEST-2"
    page.nextPublishStep()
    page.setSanxinAnswer(0, "no")
    page.setSanxinAnswer(1, "no")
    page.publishSignatureRawFile = new File(["mock"], "signature.png", { type: "image/png" })
    await page.handleConfirmPublish()
    expect(publishOrder).toHaveBeenCalledOnce()
    const [id, form] = publishOrder.mock.calls[0]
    expect(id).toBe(2)
    expect(form.get("confirm_date")).toBe("2027-01-01")
  })
})
