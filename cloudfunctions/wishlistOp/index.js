const cloud = require('wx-server-sdk')
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })
const db = cloud.database()

const ADMIN_OPENID = 'oHapF3TKIHD3JVk60hVXugsUpHGM'

// 想吃清单写操作：全部服务端校验，绕过安全规则（wishlist 客户端写已关闭）。
// 关键保证：
//   1. 调用者只能新增/修改「自己」的 want（openid 由服务端 OPENID 决定，无法伪造他人）
//   2. 只有条目创建者或管理员能改名/改分类/删除条目
//   3. wants 数组的读-改-写用事务，避免两人同时打分时互相覆盖（丢分）
//   4. 展示用的昵称/头像由服务端按 users 记录回填，杜绝伪造他人显示名
// action: 'addItem' | 'setWant' | 'editItem' | 'deleteItem'
exports.main = async (event) => {
  const { OPENID } = cloud.getWXContext()
  if (!OPENID) return { success: false, reason: 'no_login' }
  const isAdmin = OPENID === ADMIN_OPENID

  const { action, itemId, name, categoryId, level } = event

  // 想吃程度：非负有限数字（UI 标注「没有上限」，故不设上限），非法则视为未填
  const normLevel = v => {
    if (v === '' || v === null || v === undefined) return null
    const n = Number(v)
    return (isFinite(n) && n >= 0) ? n : NaN
  }

  // 服务端取调用者的展示信息（昵称/头像），作为 want 快照
  const getMe = async () => {
    try {
      const r = await db.collection('users').where({ _openid: OPENID }).limit(1).get()
      const u = r.data[0] || {}
      return { nickname: u.nickName || '', avatar: u.avatarUrl || '' }
    } catch (e) { return { nickname: '', avatar: '' } }
  }

  try {
    if (action === 'addItem') {
      const lv = normLevel(level)
      const nm = (name || '').toString().trim()
      if (!nm) return { success: false, reason: 'no_name' }
      if (lv === null || isNaN(lv)) return { success: false, reason: 'bad_level' }
      const me = await getMe()
      const res = await db.collection('wishlist').add({
        data: {
          _openid: OPENID,            // 云函数 add 不会自动写 _openid，显式写入
          name: nm,
          categoryId: categoryId || '',
          creatorId: OPENID,
          creatorName: me.nickname,
          creatorAvatar: me.avatar,
          wants: [{ openid: OPENID, nickname: me.nickname, avatar: me.avatar, level: lv, updatedAt: new Date() }],
          createdAt: db.serverDate(),
          updatedAt: db.serverDate()
        }
      })
      return { success: true, id: res._id }
    }

    if (action === 'setWant') {
      if (!itemId) return { success: false, reason: 'bad_params' }
      const lv = normLevel(level)
      if (lv === null || isNaN(lv)) return { success: false, reason: 'bad_level' }
      const me = await getMe()
      // 事务读-改-写，避免并发覆盖
      await db.runTransaction(async transaction => {
        const doc = await transaction.collection('wishlist').doc(itemId).get()
        if (!doc.data) throw new Error('not_found')
        const wants = Array.isArray(doc.data.wants) ? doc.data.wants : []
        const idx = wants.findIndex(w => w.openid === OPENID)
        const myWant = { openid: OPENID, nickname: me.nickname, avatar: me.avatar, level: lv, updatedAt: new Date() }
        if (idx >= 0) wants[idx] = myWant
        else wants.push(myWant)
        await transaction.collection('wishlist').doc(itemId).update({ data: { wants, updatedAt: new Date() } })
      })
      return { success: true }
    }

    if (action === 'editItem') {
      if (!itemId) return { success: false, reason: 'bad_params' }
      const nm = (name || '').toString().trim()
      if (!nm) return { success: false, reason: 'no_name' }
      const lv = normLevel(level) // 可选：编辑条目时可顺带改自己的想吃程度
      const me = await getMe()
      await db.runTransaction(async transaction => {
        const doc = await transaction.collection('wishlist').doc(itemId).get()
        if (!doc.data) throw new Error('not_found')
        // 仅创建者或管理员可改名/分类
        if (doc.data.creatorId !== OPENID && !isAdmin) throw new Error('forbidden')
        const update = { name: nm, categoryId: categoryId || '', updatedAt: new Date() }
        if (lv !== null && !isNaN(lv)) {
          const wants = Array.isArray(doc.data.wants) ? doc.data.wants : []
          const idx = wants.findIndex(w => w.openid === OPENID)
          const myWant = { openid: OPENID, nickname: me.nickname, avatar: me.avatar, level: lv, updatedAt: new Date() }
          if (idx >= 0) wants[idx] = myWant
          else wants.push(myWant)
          update.wants = wants
        }
        await transaction.collection('wishlist').doc(itemId).update({ data: update })
      })
      return { success: true }
    }

    if (action === 'deleteItem') {
      if (!itemId) return { success: false, reason: 'bad_params' }
      const doc = await db.collection('wishlist').doc(itemId).get().catch(() => ({ data: null }))
      if (!doc.data) return { success: false, reason: 'not_found' }
      if (doc.data.creatorId !== OPENID && !isAdmin) return { success: false, reason: 'forbidden' }
      await db.collection('wishlist').doc(itemId).remove()
      return { success: true }
    }

    return { success: false, reason: 'unknown_action' }
  } catch (err) {
    const reason = ['not_found', 'forbidden'].includes(err.message) ? err.message : undefined
    if (!reason) console.error('wishlistOp error', err)
    return { success: false, reason: reason || 'error', error: reason ? undefined : err.message }
  }
}
