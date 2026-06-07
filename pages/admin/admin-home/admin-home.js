const app = getApp()
const { col, db, callFn } = require('../../../utils/cloud')
const { ORDER_TEMPLATE_ID, CHAT_TEMPLATE_ID } = require('../../../utils/constants')

Page({
  data: {
    pendingCount: 0,
    todayOrderCount: 0,
    unreadMsgCount: 0,
    orderTokens: 0,
    chatTokens: 0
  },

  async onLoad() {
    await app.waitLogin()
    // 服务端再次验证管理员身份
    if (!app.globalData.isAdmin) {
      wx.showToast({ title: '无权限', icon: 'none' })
      wx.navigateBack()
      return
    }
    this._loadStats()
    this._loadSubscribeStatus()
  },

  onShow() {
    if (app.globalData.isAdmin) {
      this._loadStats()
      this._loadSubscribeStatus()
    }
  },

  // 查询管理员名下「剩余可推送次数」（未使用的一次性订阅 token）
  async _loadSubscribeStatus() {
    try {
      const _ = db.command
      const [orderRes, chatRes] = await Promise.all([
        col('subscribe_tokens').where({ templateId: ORDER_TEMPLATE_ID, used: _.neq(true) }).count().catch(() => ({ total: 0 })),
        col('subscribe_tokens').where({ templateId: CHAT_TEMPLATE_ID, used: _.neq(true) }).count().catch(() => ({ total: 0 }))
      ])
      this.setData({ orderTokens: orderRes.total, chatTokens: chatRes.total })
    } catch (e) {
      console.error('load subscribe status error', e)
    }
  },

  async _loadStats() {
    try {
      // 订单统计、会话未读都走云函数：conversations 仅创建者可读，管理员需绕过安全规则
      const [orderStats, chatStats] = await Promise.all([
        callFn('adminOrders', { action: 'stats' }).catch(() => null),
        callFn('adminChat', { action: 'unreadCount' }).catch(() => null)
      ])

      this.setData({
        pendingCount: orderStats ? orderStats.pendingCount : 0,
        todayOrderCount: orderStats ? orderStats.todayCount : 0,
        unreadMsgCount: chatStats && chatStats.success ? chatStats.total : 0
      })
    } catch (e) {
      console.error('load stats error', e)
    }
  },

  refreshSubscribe() {
    const tmplIds = [ORDER_TEMPLATE_ID, CHAT_TEMPLATE_ID].filter(id => id && !id.startsWith('YOUR_'))
    if (tmplIds.length === 0) {
      wx.showToast({ title: '请先配置模板ID', icon: 'none' })
      return
    }
    wx.requestSubscribeMessage({
      tmplIds,
      success: async res => {
        // 存储token（一次性订阅：每次授权仅能推送 1 条，需重复点击累积）
        const openid = app.globalData.openid
        const adds = tmplIds
          .filter(id => res[id] === 'accept')
          .map(id => db.collection('subscribe_tokens').add({
            data: { openid, templateId: id, used: false, grantedAt: db.serverDate() }
          }))
        if (adds.length === 0) {
          wx.showToast({ title: '未授权，无法推送', icon: 'none' })
          return
        }
        try { await Promise.all(adds) } catch (e) { console.error('save token error', e) }
        wx.showToast({ title: `已续签 ${adds.length} 项`, icon: 'success' })
        this._loadSubscribeStatus()
      },
      fail: () => {
        wx.showToast({ title: '续签失败，请重试', icon: 'none' })
      }
    })
  },

  goCategories() { wx.navigateTo({ url: '/pages/admin/admin-categories/admin-categories' }) },
  goMenu() { wx.navigateTo({ url: '/pages/admin/admin-menu/admin-menu' }) },
  goOrders(e) {
    const status = e && e.currentTarget && e.currentTarget.dataset.status
    const url = status
      ? `/pages/admin/admin-orders/admin-orders?status=${status}`
      : '/pages/admin/admin-orders/admin-orders'
    wx.navigateTo({ url })
  },
  goAnalytics() { wx.navigateTo({ url: '/pages/admin/admin-analytics/admin-analytics' }) },
  goAnniversaries() { wx.navigateTo({ url: '/pages/admin/admin-anniversaries/admin-anniversaries' }) },
  goAnnouncements() { wx.navigateTo({ url: '/pages/admin/admin-announcements/admin-announcements' }) },
  goChat() { wx.switchTab({ url: '/pages/chat/chat' }) }
})
