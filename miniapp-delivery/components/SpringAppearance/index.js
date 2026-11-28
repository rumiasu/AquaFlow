const appearance = require('../../utils/spring-appearance')

Component({
  properties: {
    appearance: { type: String, value: 'light' },
    preference: { type: String, value: 'system' },
    scope: String
  },
  data: { choices: appearance.choices },
  methods: {
    onSelect(e) {
      const value = e.currentTarget.dataset.value
      if (value !== this.data.preference && !appearance.select(value)) {
        wx.showToast({ title: '外观设置未保存，请重试', icon: 'none' })
      }
    }
  }
})
