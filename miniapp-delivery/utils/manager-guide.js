const guideSteps = [
  {
    target: 'overview', icon: 'building', title: '先看还差什么',
    text: '点「看水站状态」，看还有哪些必填项没完成。首页显示的是已完成的必填项数量。',
    detail: '这里的步骤只说明怎么操作，翻到下一步不会把设置算成完成。',
    action: '看水站状态'
  },
  {
    target: 'required', icon: 'products', title: '补齐必填项',
    text: '从清单里的「下一步」进入对应页面：填联系电话和水站位置，上架至少一款商品，再保存配送计费。',
    detail: '每项保存后返回首页核对。水票不做也能开业，按需设置。',
    action: '打开准备清单'
  },
  {
    target: 'launch', icon: 'opsQueue', title: '核对后开始营业',
    text: '必填项齐全后，从首页点「预览开业」，核对水站资料和接单信息。准备好了再点「确认开始营业」。',
    detail: '如果还没有「预览开业」，先回清单看有没有未完成的必填项。',
    action: '查看开业条件'
  }
]

function guideStorageKey(user) {
  return user && user.staffId && user.stationId
    ? `station-launch-guide-v1:${user.staffId}:${user.stationId}` : ''
}

module.exports = { guideSteps, guideStorageKey }
