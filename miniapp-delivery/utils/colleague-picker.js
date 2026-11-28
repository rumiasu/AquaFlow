// 原生短名单最多六项，长名单用同页的滚动选择层。离页时兑现取消，防止旧选择写回订单。
function colleagueLabels(staff) {
  const counts = new Map()
  for (const person of staff) counts.set(person.name, (counts.get(person.name) || 0) + 1)
  return staff.map(person => !person.name ? '员工 #' + person.id :
    counts.get(person.name) > 1 ? person.name + ' · #' + person.id : person.name)
}
const colleaguePicker = {
  pickColleague(options, title) {
    this.closeColleaguePicker()
    return new Promise(resolve => {
      this._finishColleaguePick = resolve
      this.setData({ colleagueNames: options, colleaguePickerTitle: typeof title === 'string' ? title : '', colleaguePickerOpen: true })
    })
  },
  onPickColleague(e) {
    const index = Number(e.currentTarget.dataset.index)
    if (!Number.isInteger(index) || index < 0 || index >= this.data.colleagueNames.length) return
    this.closeColleaguePicker(index)
  },
  closeColleaguePicker(index) {
    const finish = this._finishColleaguePick
    if (!finish) return
    this._finishColleaguePick = null
    this.setData({ colleaguePickerOpen: false, colleagueNames: [], colleaguePickerTitle: '' })
    finish(Number.isInteger(index) ? { tapIndex: index } : {})
  },
  onColleaguePanelTap() {}
}
module.exports = { colleaguePicker, colleagueLabels }
