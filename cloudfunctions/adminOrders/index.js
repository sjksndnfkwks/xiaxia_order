const cloud = require('wx-server-sdk')
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })
const db = cloud.database()
const _ = db.command

const ADMIN_OPENID = 'oHapF3TKIHD3JVk60hVXugsUpHGM'
const ALLOWED_STATUS = ['pending', 'confirmed', 'done', 'cancelled']

// 管理员订单管理：服务端运行，绕过数据库安全规则，可读/改所有用户的订单
// action: 'list' | 'stats' | 'updateStatus'
exports.main = async (event, context) => {
  const { OPENID } = cloud.getWXContext()
  if (OPENID !== ADMIN_OPENID) {
    return { success: false, reason: 'not_admin' }
  }

  const { action, status, orderId, newStatus } = event

  try {
    if (action === 'updateStatus') {
      if (!orderId || !newStatus) return { success: false, reason: 'bad_params' }
      if (!ALLOWED_STATUS.includes(newStatus)) return { success: false, reason: 'bad_status' }
      await db.collection('orders').doc(orderId).update({
        data: { status: newStatus, adminSeen: true, updatedAt: db.serverDate() }
      })
      return { success: true }
    }

    if (action === 'stats') {
      // 云函数运行在 UTC，需按北京时间（UTC+8）零点算「今日」边界，
      // 否则北京 00:00–08:00 这段会把昨天/今天统计错。
      // 取北京当天零点对应的 UTC 时刻 = 北京零点 - 8h。
      const nowBJ = new Date(Date.now() + 8 * 3600 * 1000)
      const todayStartUTC = new Date(Date.UTC(
        nowBJ.getUTCFullYear(), nowBJ.getUTCMonth(), nowBJ.getUTCDate()
      ) - 8 * 3600 * 1000)
      const today = todayStartUTC
      const [todayRes, pendingRes] = await Promise.all([
        db.collection('orders').where({ createdAt: _.gte(today) }).count(),
        db.collection('orders').where({ status: 'pending' }).count()
      ])
      return { success: true, todayCount: todayRes.total, pendingCount: pendingRes.total }
    }

    // 默认 list：返回全部订单（可按状态过滤）
    let query = db.collection('orders')
    if (status) query = query.where({ status })
    const res = await query.orderBy('createdAt', 'desc').limit(100).get()
    return { success: true, orders: res.data }
  } catch (err) {
    console.error('adminOrders error', err)
    return { success: false, error: err.message }
  }
}
