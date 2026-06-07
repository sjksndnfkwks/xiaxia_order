const app = getApp()
const cartStore = require('../../utils/cart-store')
const { col, callFn } = require('../../utils/cloud')
const { genOrderNo } = require('../../utils/time')
const { requireLogin } = require('../../utils/auth-guard')

Page({
  data: {
    cartItems: [],
    foodItems: [],
    snackItems: [],
    foodCount: 0,
    snackCount: 0,
    totalCount: 0,
    overallNote: '',
    submitting: false,
    notePopup: { show: false, itemId: '', itemName: '', note: '' }
  },

  onLoad() {
    this._sync()
    this._unsubscribe = cartStore.subscribe(() => this._sync())
  },

  onUnload() {
    if (this._unsubscribe) this._unsubscribe()
  },

  _sync() {
    const items = cartStore.getItems()
    const foodItems = items.filter(i => i.type === 'food')
    const snackItems = items.filter(i => i.type === 'snack')
    const foodCount = foodItems.reduce((s, i) => s + i.quantity, 0)
    const snackCount = snackItems.reduce((s, i) => s + i.quantity, 0)
    this.setData({ cartItems: items, foodItems, snackItems, foodCount, snackCount, totalCount: foodCount + snackCount })
  },

  plus(e) {
    const item = e.currentTarget.dataset.item
    cartStore.addItem({ itemId: item.itemId, name: item.name, imageUrl: item.imageUrl, type: item.type })
  },

  minus(e) {
    cartStore.removeItem(e.currentTarget.dataset.id)
  },

  editNote(e) {
    const { id, name, note } = e.currentTarget.dataset
    this.setData({ notePopup: { show: true, itemId: id, itemName: name, note } })
  },

  onNoteClose() {
    this.setData({ 'notePopup.show': false })
    this._sync()
  },

  onOverallNoteInput(e) {
    this.setData({ overallNote: e.detail.value })
  },

  goFood() {
    wx.switchTab({ url: '/pages/food/food' })
  },

  async submitOrder() {
    if (this.data.submitting) return
    const { foodItems, snackItems, totalCount, overallNote } = this.data
    if (totalCount === 0) return

    // 先等登录完成，避免新用户抢跑（openid 尚未就绪）导致误弹登录框
    await app.waitLogin()

    if (!(await requireLogin('下单需要登录后才能使用，是否立即登录？'))) return

    // 未设置昵称或头像的新用户，先引导去「我的」完善资料，否则订单没有下单人信息
    const ui = app.globalData.userInfo || {}
    if (!ui.nickName || !ui.avatarUrl) {
      const go = await new Promise(resolve => {
        wx.showModal({
          title: '完善资料',
          content: '下单前请先设置昵称和头像，方便确认订单归属～',
          confirmText: '去设置',
          cancelText: '稍后',
          success: r => resolve(r.confirm),
          fail: () => resolve(false)
        })
      })
      if (go) wx.switchTab({ url: '/pages/profile/profile' })
      return
    }

    this.setData({ submitting: true })

    try {
      const db = wx.cloud.database()
      const openid = app.globalData.openid
      const orderNo = genOrderNo()

      const orderData = {
        orderNo,
        userId: openid,
        userNickName: ui.nickName || '',
        userAvatarUrl: ui.avatarUrl || '',
        status: 'pending',
        overallNote: overallNote.trim(),
        foodItems: foodItems.map(i => ({
          itemId: i.itemId,
          name: i.name,
          imageUrl: i.imageUrl,
          quantity: i.quantity,
          note: i.note || ''
        })),
        snackItems: snackItems.map(i => ({
          itemId: i.itemId,
          name: i.name,
          imageUrl: i.imageUrl,
          quantity: i.quantity,
          note: i.note || ''
        })),
        totalFoodCount: foodItems.reduce((s, i) => s + i.quantity, 0),
        totalSnackCount: snackItems.reduce((s, i) => s + i.quantity, 0),
        adminSeen: false,
        createdAt: db.serverDate(),
        updatedAt: db.serverDate()
      }

      const addRes = await db.collection('orders').add({ data: orderData })

      // 推送通知给管理员：只传 orderId，推送内容由云函数按数据库记录拼装（防伪造）
      callFn('sendOrderNotify', { orderId: addRes._id })
        .catch(e => console.warn('notify failed', e))

      // 清空购物车
      cartStore.clear()

      wx.showToast({ title: '下单成功！', icon: 'success', duration: 1500 })
      setTimeout(() => wx.switchTab({ url: '/pages/food/food' }), 1500)
    } catch (e) {
      console.error('submit order error', e)
      wx.showToast({ title: '下单失败，请重试', icon: 'none' })
      this.setData({ submitting: false })
    }
  }
})
