const appearance = require('../../utils/spring-appearance')
const motion = require('../../utils/spring-motion')

Component({
  properties: {
    appearance: { type: String, value: 'light' },
    preference: { type: String, value: 'system' },
    motion: { type: String, value: 'light' },
    scope: String
  },
  data: { choices: appearance.choices, motionChoices: motion.choices },
  methods: {
    onSelect(e) {
      const value = e.currentTarget.dataset.value
      if (value !== this.data.preference && !appearance.select(value)) {
        wx.showToast({ title: '外观设置未保存，请重试', icon: 'none' })
      }
    },
    onMotionSelect(e) {
      const value = e.currentTarget.dataset.value
      if (value === this.data.motion) return
      if (motion.select(value)) this.triggerEvent('motionchange', { value })
      else wx.showToast({ title: '动效设置未保存，请重试', icon: 'none' })
    }
  }
})
