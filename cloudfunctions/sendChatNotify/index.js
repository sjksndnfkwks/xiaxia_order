const cloud = require('wx-server-sdk')
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })
const db = cloud.database()

const ADMIN_OPENID = process.env.ADMIN_OPENID || 'oHapF3TKIHD3JVk60hVXugsUpHGM'
const CHAT_TEMPLATE_ID = process.env.CHAT_TEMPLATE_ID || 'vHFVvCN3I76SvvyL2_hlsLjkACQNtoc9iTGwiTUrVdo'

exports.main = async (event, context) => {
  const { OPENID } = cloud.getWXContext()
  const { messagePreview } = event

  // 校验调用者：必须是已登录的真实用户，且管理员不给自己发。
  // 发送者昵称以数据库 users 记录为准，不接受客户端传入，防止伪造身份刷推送。
  if (!OPENID || OPENID === ADMIN_OPENID) return { success: false, reason: 'forbidden' }

  let senderName = '新朋友'
  try {
    const ur = await db.collection('users').where({ _openid: OPENID }).limit(1).get()
    if (ur.data.length && ur.data[0].nickName) senderName = ur.data[0].nickName
  } catch (e) { /* 用默认名 */ }

  // 查询可用token
  const tokenRes = await db.collection('subscribe_tokens')
    .where({ openid: ADMIN_OPENID, templateId: CHAT_TEMPLATE_ID, used: false })
    .limit(1)
    .get()

  if (tokenRes.data.length === 0) {
    return { success: false, reason: 'no_token' }
  }

  const token = tokenRes.data[0]

  try {
    await cloud.openapi.subscribeMessage.send({
      touser: ADMIN_OPENID,
      templateId: CHAT_TEMPLATE_ID,
      page: 'pages/admin/admin-home/admin-home',
      data: {
        thing1: { value: senderName.substring(0, 20) },
        thing2: { value: (messagePreview || '发来了一条消息').toString().substring(0, 20) }
      }
    })

    await db.collection('subscribe_tokens').doc(token._id).update({
      data: { used: true, usedAt: db.serverDate() }
    })

    return { success: true }
  } catch (err) {
    console.error('sendChatNotify error', err)
    return { success: false, error: err.message }
  }
}
