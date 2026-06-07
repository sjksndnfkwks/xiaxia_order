const cloud = require('wx-server-sdk')
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })
const db = cloud.database()
const _ = db.command

const ADMIN_OPENID = 'oHapF3TKIHD3JVk60hVXugsUpHGM'

// 管理员聊天管理：服务端运行，绕过安全规则。
// conversations 已设为「仅创建者可读写」，会话文档创建者是用户本人，
// 管理员无法在客户端读/改这些文档，所有管理员侧操作改走本云函数。
// action: 'listContacts' | 'unreadCount' | 'markRead' | 'setRemark' | 'touchReply' | 'deleteMessage' | 'recallMessage'
exports.main = async (event) => {
  const { OPENID } = cloud.getWXContext()
  const { action, userId, remark, preview, messageId } = event

  // 一次性维护操作 backfillOwnerId 允许在「云端测试」面板执行（无登录态 OPENID 为空）。
  // 真实客户端调用一定带 OPENID，普通用户的 OPENID 不等于管理员，无法触达该分支。
  const isConsole = !OPENID
  const allowed = OPENID === ADMIN_OPENID || (action === 'backfillOwnerId' && isConsole)
  if (!allowed) {
    return { success: false, reason: 'not_admin' }
  }

  try {
    if (action === 'listContacts') {
      const res = await db.collection('conversations')
        .orderBy('lastMessageAt', 'desc')
        .limit(100)
        .get()
      const conversations = res.data || []
      // 用 users 兜底头像/昵称（会话快照缺失时）；云函数可读全部 users
      const userIds = [...new Set(conversations.map(c => c.userId).filter(Boolean))]
      const users = {}
      for (let i = 0; i < userIds.length; i += 20) {
        const ids = userIds.slice(i, i + 20)
        const ur = await db.collection('users').where({ _openid: _.in(ids) }).get()
        ;(ur.data || []).forEach(u => { users[u._openid] = { nickName: u.nickName, avatarUrl: u.avatarUrl } })
      }
      return { success: true, conversations, users }
    }

    if (action === 'unreadCount') {
      const res = await db.collection('conversations').where({ unreadByAdmin: _.gt(0) }).get()
      const total = (res.data || []).reduce((s, c) => s + (c.unreadByAdmin || 0), 0)
      return { success: true, total }
    }

    if (action === 'markRead') {
      if (!userId) return { success: false, reason: 'bad_params' }
      await db.collection('conversations').doc(`conv_${userId}`)
        .update({ data: { unreadByAdmin: 0 } }).catch(() => {})
      return { success: true }
    }

    if (action === 'setRemark') {
      if (!userId) return { success: false, reason: 'bad_params' }
      await db.collection('conversations').doc(`conv_${userId}`)
        .update({ data: { adminRemark: String(remark || '').slice(0, 50) } })
      return { success: true }
    }

    if (action === 'touchReply') {
      // 管理员回复后更新会话预览/时间（不改 unreadByAdmin）
      if (!userId) return { success: false, reason: 'bad_params' }
      await db.collection('conversations').doc(`conv_${userId}`)
        .update({ data: { lastMessage: String(preview || '').slice(0, 50), lastMessageAt: db.serverDate() } })
        .catch(() => {})
      return { success: true }
    }

    if (action === 'deleteMessage') {
      if (!messageId) return { success: false, reason: 'bad_params' }
      await db.collection('messages').doc(messageId).remove().catch(() => {})
      return { success: true }
    }

    if (action === 'recallMessage') {
      if (!messageId) return { success: false, reason: 'bad_params' }
      await db.collection('messages').doc(messageId).update({ data: { recalled: true } })
      return { success: true }
    }

    if (action === 'backfillOwnerId') {
      // 一次性迁移：给历史消息补 ownerId（= conversationId 去掉 conv_ 前缀），
      // 之后才能把 messages 读规则收紧为「仅本人或管理员可读」而不丢历史。
      // 按会话分组批量更新；执行后返回处理的会话数与更新条数，可重复执行直到 remaining 为 0。
      const grouped = await db.collection('messages').aggregate()
        .match({ ownerId: _.exists(false) })
        .group({ _id: '$conversationId' })
        .limit(200)
        .end()
      let updated = 0
      let convCount = 0
      for (const g of (grouped.list || [])) {
        const cid = g._id
        if (typeof cid !== 'string' || cid.indexOf('conv_') !== 0) continue
        const ownerId = cid.slice('conv_'.length)
        if (!ownerId) continue
        const r = await db.collection('messages')
          .where({ conversationId: cid, ownerId: _.exists(false) })
          .update({ data: { ownerId } })
        updated += (r && r.stats && r.stats.updated) || 0
        convCount++
      }
      const remainingRes = await db.collection('messages').where({ ownerId: _.exists(false) }).count()
      return { success: true, conversations: convCount, updated, remaining: remainingRes.total }
    }

    return { success: false, reason: 'unknown_action' }
  } catch (err) {
    console.error('adminChat error', err)
    return { success: false, error: err.message }
  }
}
