const cloud = require('wx-server-sdk')
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })
const db = cloud.database()

const ADMIN_OPENID = 'oHapF3TKIHD3JVk60hVXugsUpHGM'

// 管理员删除联系人：服务端运行，绕过安全规则（客户端删不掉别人创建的会话/消息文档）
// event: { userId, clearHistory }
//   - 始终删除会话文档 conv_<userId>，联系人从管理员列表消失
//   - clearHistory 为 true 时一并删除该会话所有消息，下次对方发消息从空白开始
//   - clearHistory 为 false 时保留消息，对方再次发消息会重建会话并加载历史记录
// 对方端不读 conversations，删除不会对其产生任何提示
exports.main = async (event) => {
  const { OPENID } = cloud.getWXContext()
  if (OPENID !== ADMIN_OPENID) {
    return { success: false, reason: 'not_admin' }
  }

  const { userId, clearHistory } = event
  if (!userId) return { success: false, reason: 'bad_params' }

  const conversationId = `conv_${userId}`
  try {
    // 删会话文档（文档可能不存在，忽略错误）
    await db.collection('conversations').doc(conversationId).remove().catch(() => {})

    let removedMessages = 0
    if (clearHistory) {
      // 云函数环境下 where().remove() 可批量删除该会话的全部消息
      const res = await db.collection('messages').where({ conversationId }).remove()
      removedMessages = (res && res.stats && res.stats.removed) || 0
    }

    return { success: true, removedMessages }
  } catch (err) {
    console.error('deleteConversation error', err)
    return { success: false, error: err.message }
  }
}
