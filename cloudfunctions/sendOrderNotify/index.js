const cloud = require('wx-server-sdk')
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })
const db = cloud.database()

const ADMIN_OPENID = process.env.ADMIN_OPENID || 'oHapF3TKIHD3JVk60hVXugsUpHGM'
// 在微信公众平台申请的订单通知模板ID（订单受理通知）
const ORDER_TEMPLATE_ID = process.env.ORDER_TEMPLATE_ID || 'o5FygjH70JJ-atVo0quL7ttEcDF6ENZz_YbcNo27HNk'

// 北京时间 YYYY-MM-DD HH:mm:ss
function beijingNow() {
  const d = new Date(Date.now() + 8 * 3600 * 1000)
  const p = n => String(n).padStart(2, '0')
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())}`
}

exports.main = async (event, context) => {
  const { OPENID } = cloud.getWXContext()
  const { orderId } = event

  // 1. 校验调用者：必须是订单的真实下单人。推送内容一律以数据库记录为准，
  //    不接受客户端传入的订单号/内容，杜绝伪造推送与刷推送耗尽 token。
  if (!OPENID || !orderId) return { success: false, reason: 'bad_params' }

  let order
  try {
    const res = await db.collection('orders').doc(orderId).get()
    order = res.data
  } catch (e) {
    return { success: false, reason: 'order_not_found' }
  }
  if (!order) return { success: false, reason: 'order_not_found' }
  if (order.userId !== OPENID && order._openid !== OPENID) {
    return { success: false, reason: 'not_owner' }
  }
  // 去重：每笔订单只推送一次，防止本人反复调用刷推送 / 耗尽管理员订阅次数
  if (order.notified) return { success: false, reason: 'already_notified' }

  // 由订单记录拼推送内容
  const names = []
  ;(order.foodItems || []).concat(order.snackItems || []).forEach(i => { if (i && i.name) names.push(i.name) })
  let content = names.slice(0, 2).join('、') || '若干'
  if (names.length > 2) content += `等${names.length}样`
  const overallNote = (order.overallNote || '无').toString()

  // 2. 查询管理员是否有可用的 subscribe token
  const tokenRes = await db.collection('subscribe_tokens')
    .where({ openid: ADMIN_OPENID, templateId: ORDER_TEMPLATE_ID, used: false })
    .limit(1)
    .get()

  if (tokenRes.data.length === 0) {
    console.warn('No available subscribe token for admin')
    return { success: false, reason: 'no_token' }
  }

  const token = tokenRes.data[0]

  try {
    // 3. 发送订阅消息
    // 字段编号对应「订单受理通知」模板：
    // character_string1=订单号 thing3=订单内容 time4=下单时间 thing5=备注
    await cloud.openapi.subscribeMessage.send({
      touser: ADMIN_OPENID,
      templateId: ORDER_TEMPLATE_ID,
      page: 'pages/admin/admin-orders/admin-orders',
      data: {
        character_string1: { value: String(order.orderNo || '').substring(0, 32) },
        thing3: { value: content.substring(0, 20) },
        time4: { value: beijingNow() },
        thing5: { value: overallNote.substring(0, 20) }
      }
    })

    // 4. 标记token已使用 + 标记订单已通知（去重）
    await Promise.all([
      db.collection('subscribe_tokens').doc(token._id).update({
        data: { used: true, usedAt: db.serverDate() }
      }),
      db.collection('orders').doc(orderId).update({
        data: { notified: true }
      })
    ])

    return { success: true }
  } catch (err) {
    console.error('sendOrderNotify error', err)
    return { success: false, error: err.message }
  }
}
