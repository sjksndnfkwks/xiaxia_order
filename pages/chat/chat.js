const app = getApp()
const { db, uploadFile, callFn } = require('../../utils/cloud')
const { EMOJI_LIST } = require('../../utils/constants')
const { formatChatTime } = require('../../utils/time')
const { requireLogin } = require('../../utils/auth-guard')

Page({
  data: {
    messages: [],
    myOpenid: '',
    myAvatar: '',
    adminAvatar: '/assets/images/stitch-banner.png',
    peerAvatar: '/assets/images/stitch-banner.png',
    inputText: '',
    voiceMode: false,
    recording: false,
    showEmoji: false,
    showExtra: false,
    scrollId: 'msg-bottom',
    emojiList: EMOJI_LIST,
    quotingMsg: null,
    multiSelect: false,
    selectedIds: [],
    menuShow: false,
    menuX: 0,
    menuY: 0,
    menuMsg: null,
    menuCanCopy: false,
    mergedDetail: null,
    showFullscreenBtn: false,
    fullscreenEdit: false,
    fullscreenInput: '',
    // 管理员侧边栏
    isAdmin: false,
    sidebarOpen: false,
    contacts: [],
    currentUserId: '',
    currentContact: null,
    // 备注编辑
    remarkEditing: null,
    remarkInput: '',
    // 删除联系人弹窗
    deleteTarget: null,
    deleteClearHistory: false
  },

  _watcher: null,
  _recorder: null,
  _cancelled: false,

  async onLoad() {
    // 删除按钮宽 140rpx，换算成 px（触摸位移是 px），用于左滑展开/回弹判定
    const winW = (wx.getWindowInfo ? wx.getWindowInfo().windowWidth : 375) || 375
    this._openPx = 140 * winW / 750
    await app.waitLogin()
    const { openid, userInfo, isAdmin } = app.globalData
    this.setData({
      myOpenid: openid,
      myAvatar: userInfo?.avatarUrl || '',
      isAdmin: !!isAdmin,
      sidebarOpen: !!isAdmin
    })
    if (isAdmin) {
      await this._loadContacts()
    } else {
      this.setData({
        currentUserId: openid,
        peerAvatar: this.data.adminAvatar
      })
      this._startWatch()
    }
  },

  onShow() {
    if (typeof this.getTabBar === 'function' && this.getTabBar()) {
      this.getTabBar().setData({ selected: 2, hidden: false })
    }
    const { openid, isAdmin, userInfo } = app.globalData
    const latestAvatar = userInfo?.avatarUrl || ''

    // 账号切换：openid 或 isAdmin 变了，重置整个聊天页状态
    if (openid !== this.data.myOpenid || !!isAdmin !== this.data.isAdmin) {
      this._closeWatch()
      this.setData({
        myOpenid: openid || '',
        myAvatar: latestAvatar,
        isAdmin: !!isAdmin,
        sidebarOpen: !!isAdmin,
        currentUserId: isAdmin ? '' : (openid || ''),
        currentContact: null,
        peerAvatar: this.data.adminAvatar,
        messages: [],
        contacts: [],
        multiSelect: false,
        selectedIds: []
      })
      if (isAdmin) {
        this._loadContacts()
      } else if (openid) {
        this._startWatch()
      }
      return
    }

    if (latestAvatar !== this.data.myAvatar) {
      this.setData({ myAvatar: latestAvatar })
    }
    if (isAdmin) {
      this._loadContacts()
      if (this.data.currentUserId && !this._watcher) this._startWatch()
    } else if (!this._watcher && openid) {
      this._startWatch()
    }
  },

  onHide() { this._closeWatch() },
  onUnload() { this._closeWatch() },

  // ── 联系人列表（管理员） ──
  async _loadContacts() {
    try {
      // conversations 为「仅创建者可读写」，管理员（非创建者）不能直接读，走云函数
      const res = await callFn('adminChat', { action: 'listContacts' })
      if (!res || !res.success) return
      const convs = res.conversations || []
      const userMap = res.users || {}
      const contacts = convs.map(c => {
        const u = userMap[c.userId] || {}
        // 优先用会话里快照的头像/昵称（管理员读不到别人的 users 记录），users 仅作兜底
        const nickName = c.userNickName || u.nickName || '微信用户'
        const avatarUrl = c.userAvatar || u.avatarUrl || '/assets/images/stitch-wave.png'
        return {
          userId: c.userId,
          convId: c._id,
          nickName,
          avatarUrl,
          remark: c.adminRemark || '',
          displayName: c.adminRemark || nickName,
          lastMessage: c.lastMessage || '',
          lastTimeStr: c.lastMessageAt ? formatChatTime(c.lastMessageAt) : '',
          unread: c.unreadByAdmin || 0
        }
      })
      // 列表会随消息推送频繁重建，重建后保持已左滑展开的那一项
      if (this._swipeOpenId) {
        const oi = contacts.findIndex(c => c.userId === this._swipeOpenId)
        if (oi >= 0) { contacts[oi].swipeX = -(this._openPx || 75); contacts[oi].swiping = false }
        else this._swipeOpenId = ''
      }
      const patch = { contacts }
      // 如果当前选中的联系人已存在，更新 currentContact
      if (this.data.currentUserId) {
        const cur = contacts.find(x => x.userId === this.data.currentUserId)
        if (cur) {
          patch.currentContact = cur
          patch.peerAvatar = cur.avatarUrl
        }
      }
      this.setData(patch)
    } catch (e) {
      console.error('load contacts error', e)
    }
  },

  toggleSidebar() {
    const next = !this.data.sidebarOpen
    this.setData({ sidebarOpen: next })
    if (next) this._loadContacts()
  },

  selectContact(e) {
    const userId = e.currentTarget.dataset.id
    // 该项处于左滑展开态：点击先收起，不进入会话
    if (this._swipeOpenId === userId) {
      this._setSwipeX(userId, 0, false)
      this._swipeOpenId = ''
      return
    }
    if (!userId || userId === this.data.currentUserId) {
      this.setData({ sidebarOpen: false })
      return
    }
    const contact = this.data.contacts.find(c => c.userId === userId)
    this._closeWatch()
    this.setData({
      currentUserId: userId,
      currentContact: contact || null,
      peerAvatar: contact?.avatarUrl || this.data.adminAvatar,
      messages: [],
      sidebarOpen: false,
      multiSelect: false,
      selectedIds: []
    })
    this._startWatch()
    // 清除该联系人未读（管理员改不了别人创建的会话文档，走云函数）
    callFn('adminChat', { action: 'markRead', userId }).catch(() => {})
    const idx = this.data.contacts.findIndex(c => c.userId === userId)
    if (idx >= 0) {
      const updated = [...this.data.contacts]
      updated[idx] = { ...updated[idx], unread: 0 }
      this.setData({ contacts: updated })
    }
  },

  // ── 左滑删除联系人 ──
  _setSwipeX(userId, x, swiping) {
    const idx = this.data.contacts.findIndex(c => c.userId === userId)
    if (idx < 0) return
    const patch = {}
    patch[`contacts[${idx}].swipeX`] = x
    if (swiping !== undefined) patch[`contacts[${idx}].swiping`] = swiping
    this.setData(patch)
  },

  onContactTouchStart(e) {
    const userId = e.currentTarget.dataset.id
    // 起手前先收起其它已展开项，保持同时只有一个打开
    if (this._swipeOpenId && this._swipeOpenId !== userId) {
      this._setSwipeX(this._swipeOpenId, 0, false)
      this._swipeOpenId = ''
    }
    this._touch = {
      userId,
      startX: e.touches[0].clientX,
      startY: e.touches[0].clientY,
      baseX: this._swipeOpenId === userId ? -this._openPx : 0,
      decided: false,
      horizontal: false,
      moved: false
    }
  },

  onContactTouchMove(e) {
    const t = this._touch
    if (!t) return
    const dx = e.touches[0].clientX - t.startX
    const dy = e.touches[0].clientY - t.startY
    // 首次超过阈值时判定方向：纵向则交给列表滚动，不再拦截
    if (!t.decided) {
      if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return
      t.decided = true
      t.horizontal = Math.abs(dx) > Math.abs(dy)
      if (t.horizontal) this._setSwipeX(t.userId, t.baseX, true)
    }
    if (!t.horizontal) return
    t.moved = true
    let x = t.baseX + dx
    if (x > 0) x = 0
    if (x < -this._openPx) x = -this._openPx
    this._setSwipeX(t.userId, x)
  },

  onContactTouchEnd(e) {
    const t = this._touch
    this._touch = null
    if (!t || !t.moved) return
    const ct = e.changedTouches && e.changedTouches[0]
    const endX = ct ? ct.clientX : t.startX
    const finalX = t.baseX + (endX - t.startX)
    // 滑过半个按钮宽就吸附为展开，否则回弹
    const open = finalX < -this._openPx / 2
    this._setSwipeX(t.userId, open ? -this._openPx : 0, false)
    this._swipeOpenId = open ? t.userId : ''
  },

  confirmDeleteContact(e) {
    const userId = e.currentTarget.dataset.id
    const c = this.data.contacts.find(x => x.userId === userId)
    if (!c) return
    // 打开删除弹窗，「是否清空聊天记录」作为弹窗内的勾选项，默认不清空（保留历史）
    this.setData({ deleteTarget: c, deleteClearHistory: false })
  },

  toggleDeleteClear() {
    this.setData({ deleteClearHistory: !this.data.deleteClearHistory })
  },

  cancelDeleteContact() {
    const t = this.data.deleteTarget
    this.setData({ deleteTarget: null })
    if (t) { this._setSwipeX(t.userId, 0, false); this._swipeOpenId = '' }
  },

  confirmDelete() {
    const t = this.data.deleteTarget
    if (!t) return
    const clearHistory = this.data.deleteClearHistory
    this.setData({ deleteTarget: null })
    this._doDeleteContact(t.userId, clearHistory)
  },

  async _doDeleteContact(userId, clearHistory) {
    wx.showLoading({ title: '删除中', mask: true })
    try {
      const res = await callFn('deleteConversation', { userId, clearHistory })
      if (!res || !res.success) throw new Error((res && res.reason) || 'fail')
      const patch = { contacts: this.data.contacts.filter(c => c.userId !== userId) }
      // 正在和被删联系人聊天时，关闭会话回到未选状态
      if (this.data.currentUserId === userId) {
        this._closeWatch()
        patch.currentUserId = ''
        patch.currentContact = null
        patch.messages = []
        patch.peerAvatar = this.data.adminAvatar
      }
      this._swipeOpenId = ''
      this.setData(patch)
      wx.hideLoading()
      wx.showToast({ title: '已删除', icon: 'success' })
    } catch (err) {
      wx.hideLoading()
      console.error('delete contact error', err)
      wx.showToast({ title: '删除失败', icon: 'none' })
    }
  },

  // ── 备注编辑 ──
  startEditRemark(e) {
    const userId = e.currentTarget.dataset.id
    const c = this.data.contacts.find(x => x.userId === userId)
    if (!c) return
    this.setData({ remarkEditing: c, remarkInput: c.remark || '' })
  },

  onRemarkInput(e) { this.setData({ remarkInput: e.detail.value }) },

  cancelEditRemark() { this.setData({ remarkEditing: null, remarkInput: '' }) },

  async saveRemark() {
    const c = this.data.remarkEditing
    if (!c) return
    const remark = (this.data.remarkInput || '').trim()
    try {
      const res = await callFn('adminChat', { action: 'setRemark', userId: c.userId, remark })
      if (!res || !res.success) throw new Error('fail')
      const contacts = this.data.contacts.map(x => x.userId === c.userId
        ? { ...x, remark, displayName: remark || x.nickName }
        : x)
      const patch = { contacts, remarkEditing: null, remarkInput: '' }
      if (this.data.currentUserId === c.userId) {
        patch.currentContact = contacts.find(x => x.userId === c.userId)
      }
      this.setData(patch)
      wx.showToast({ title: '已保存', icon: 'success' })
    } catch (err) {
      console.error('save remark', err)
      wx.showToast({ title: '保存失败', icon: 'none' })
    }
  },

  _startWatch() {
    const isAdmin = app.globalData.isAdmin
    let conversationId
    if (isAdmin) {
      if (!this.data.currentUserId) return
      conversationId = `conv_${this.data.currentUserId}`
    } else {
      conversationId = `conv_${app.globalData.openid}`
    }

    this._watcher = db.collection('messages')
      .where({ conversationId })
      .orderBy('createdAt', 'asc')
      .watch({
        onChange: snapshot => {
          const ids = this.data.selectedIds
          const msgs = this._processMessages(snapshot.docs).map(m => ({
            ...m, selected: ids.indexOf(m._id) !== -1
          }))
          this.setData({ messages: msgs }, () => {
            this.setData({ scrollId: 'msg-bottom' })
          })
          if (app.globalData.isAdmin) this._loadContacts()
        },
        onError: err => {
          console.error('watch error', err)
          setTimeout(() => this._startWatch(), 1000)
        }
      })
  },

  _extractTime(createdAt) {
    if (!createdAt) return 0
    if (createdAt instanceof Date) return createdAt.getTime()
    if (typeof createdAt === 'object' && createdAt.$date) return createdAt.$date
    const d = new Date(createdAt)
    return isNaN(d.getTime()) ? 0 : d.getTime()
  },

  _processMessages(docs) {
    const FIVE_MIN = 5 * 60 * 1000
    let prevTime = 0
    return docs.map((m, i) => {
      const t = this._extractTime(m.createdAt)
      const showTime = i === 0 || (t > 0 && t - prevTime > FIVE_MIN)
      if (t > 0) prevTime = t
      const processed = {
        ...m,
        showTime,
        timeLabel: showTime ? formatChatTime(m.createdAt) : ''
      }
      if (m.type === 'merged' && Array.isArray(m.mergedItems)) {
        processed.mergedPreview = m.mergedItems.slice(0, 3).map((it, idx) => ({ ...it, idx }))
      }
      return processed
    })
  },

  _closeWatch() {
    if (this._watcher) {
      this._watcher.close()
      this._watcher = null
    }
  },

  onInput(e) {
    this.setData({ inputText: e.detail.value, showEmoji: false, showExtra: false })
  },

  onLineChange(e) {
    const lines = (e.detail && e.detail.lineCount) || 0
    const should = lines >= 7
    if (should !== this.data.showFullscreenBtn) {
      this.setData({ showFullscreenBtn: should })
    }
  },

  openFullscreenEdit() {
    this.setData({
      fullscreenEdit: true,
      fullscreenInput: this.data.inputText,
      showEmoji: false,
      showExtra: false
    })
  },

  onFullscreenInput(e) {
    this.setData({ fullscreenInput: e.detail.value })
  },

  cancelFullscreenEdit() {
    this.setData({
      inputText: this.data.fullscreenInput,
      fullscreenEdit: false,
      fullscreenInput: ''
    })
  },

  sendFromFullscreen() {
    const text = (this.data.fullscreenInput || '').trim()
    this.setData({ fullscreenEdit: false, fullscreenInput: '', inputText: text })
    if (text) this.sendText()
  },

  async _sendMsg(data) {
    const isAdmin = app.globalData.isAdmin
    if (!isAdmin && !(await requireLogin('发送消息需要登录后才能使用，是否立即登录？'))) return
    const myOpenid = app.globalData.openid
    const targetUserId = isAdmin ? this.data.currentUserId : myOpenid
    if (!targetUserId) {
      wx.showToast({ title: isAdmin ? '请先选择联系人' : '登录失败', icon: 'none' })
      return
    }
    if (!isAdmin) {
      const nick = app.globalData.userInfo && app.globalData.userInfo.nickName
      if (!nick) {
        wx.showModal({
          title: '请先完善资料',
          content: '请先到「我的」页设置头像和昵称后再发送消息',
          confirmText: '去设置',
          success: r => { if (r.confirm) wx.switchTab({ url: '/pages/profile/profile' }) }
        })
        return
      }
    }
    const conversationId = `conv_${targetUserId}`
    const myInfo = app.globalData.userInfo || {}

    const msgData = {
      conversationId,
      // 会话所属用户的 openid（用户侧=本人，管理员侧=被回复用户）。
      // 用于按字段配置 messages 安全规则：仅本人或管理员可读，关闭「全员可读」隐私漏洞。
      ownerId: targetUserId,
      senderId: myOpenid,
      senderRole: isAdmin ? 'admin' : 'user',
      // 快照发送者头像/昵称：管理员读不到别人的 users 记录（安全规则），
      // 把头像随消息一起存，对方才能正确显示
      senderName: myInfo.nickName || '',
      senderAvatar: myInfo.avatarUrl || '',
      createdAt: db.serverDate(),
      recalled: false,
      ...data
    }

    await db.collection('messages').add({ data: msgData })

    const preview = data.type === 'text' ? data.content : `[${data.type}]`

    if (isAdmin) {
      // conversations 仅创建者（用户本人）可写，管理员回复后的会话预览更新走云函数
      callFn('adminChat', { action: 'touchReply', userId: targetUserId, preview }).catch(() => {})
    } else {
      // 用户是会话文档创建者，可直接客户端写
      const convRef = db.collection('conversations').doc(conversationId)
      // 注意：inc 原子自增只在 update() 生效，放进 set() 会被当普通值导致未读数不累加。
      const updateData = {
        lastMessage: preview,
        lastMessageAt: db.serverDate(),
        unreadByAdmin: db.command.inc(1),
        // 把用户头像/昵称写入会话，管理员侧联系人列表/标题才能显示
        userNickName: myInfo.nickName || '',
        userAvatar: myInfo.avatarUrl || ''
      }
      // 会话首条消息时文档还不存在，update 不会创建，需用 set 初始化
      const initData = {
        userId: targetUserId,
        createdAt: db.serverDate(),
        lastMessage: preview,
        lastMessageAt: db.serverDate(),
        unreadByAdmin: 1,
        userNickName: myInfo.nickName || '',
        userAvatar: myInfo.avatarUrl || ''
      }
      // 先 update（自增生效），文档不存在（updated=0）或出错时再 set 初始化
      convRef.update({ data: updateData })
        .then(res => { if (!res.stats || !res.stats.updated) convRef.set({ data: initData }).catch(() => {}) })
        .catch(() => convRef.set({ data: initData }).catch(() => {}))
    }

    if (!isAdmin) {
      callFn('sendChatNotify', {
        messagePreview: preview.substring(0, 20),
        senderName: app.globalData.userInfo?.nickName || '新朋友'
      }).catch(() => {})
    }
  },

  sendText() {
    const text = this.data.inputText.trim()
    if (!text) return
    const msgData = { type: 'text', content: text }
    if (this.data.quotingMsg) {
      msgData.quotedMsg = {
        _id: this.data.quotingMsg._id,
        content: this.data.quotingMsg.content || '',
        type: this.data.quotingMsg.type,
        senderId: this.data.quotingMsg.senderId
      }
    }
    this.setData({ inputText: '', quotingMsg: null })
    this._sendMsg(msgData)
  },

  insertEmoji(e) {
    const emoji = e.currentTarget.dataset.emoji
    this.setData({ inputText: this.data.inputText + emoji })
  },

  deleteLastChar() {
    const text = this.data.inputText
    if (!text) return
    const arr = [...text]
    arr.pop()
    this.setData({ inputText: arr.join('') })
  },

  closePanels() {
    this.setData({ showEmoji: false, showExtra: false })
  },

  clearQuote() {
    this.setData({ quotingMsg: null })
  },

  async sendImage() {
    this.setData({ showExtra: false })
    wx.chooseMedia({
      count: 1,
      mediaType: ['image'],
      success: async res => {
        const path = res.tempFiles[0].tempFilePath
        wx.showLoading({ title: '发送中...' })
        try {
          const fileID = await uploadFile(path, 'chat')
          await this._sendMsg({ type: 'image', mediaUrl: fileID, content: '[图片]' })
        } finally {
          wx.hideLoading()
        }
      }
    })
  },

  async sendVideo() {
    this.setData({ showExtra: false })
    wx.chooseMedia({
      count: 1,
      mediaType: ['video'],
      maxDuration: 60,
      success: async res => {
        const path = res.tempFiles[0].tempFilePath
        wx.showLoading({ title: '发送中...' })
        try {
          const fileID = await uploadFile(path, 'chat')
          await this._sendMsg({ type: 'video', mediaUrl: fileID, content: '[视频]' })
        } finally {
          wx.hideLoading()
        }
      }
    })
  },

  toggleVoice() {
    this.setData({ voiceMode: !this.data.voiceMode, showEmoji: false, showExtra: false })
  },

  toggleEmoji() {
    this.setData({ showEmoji: !this.data.showEmoji, showExtra: false })
  },

  toggleExtra() {
    this.setData({ showExtra: !this.data.showExtra, showEmoji: false })
  },

  _initRecorder() {
    if (this._recorder) return this._recorder
    const rm = wx.getRecorderManager()
    rm.onStart(() => {
      this._recording = true
      this.setData({ recording: true })
      // 录音真正启动前用户已松手：立即停止
      if (this._stopRequested) rm.stop()
    })
    rm.onStop(res => {
      this._recording = false
      this._handleRecordStop({ tempFilePath: res.tempFilePath, duration: res.duration })
    })
    rm.onError(err => {
      console.error('recorder error', err)
      this._recording = false
      this.setData({ recording: false })
      wx.showToast({ title: '录音失败', icon: 'none' })
    })
    this._recorder = rm
    return rm
  },

  startRecord() {
    this._cancelled = false
    this._stopRequested = false
    const rm = this._initRecorder()
    rm.start({ format: 'aac', duration: 60000 })
  },

  stopRecord() {
    this._stopRequested = true
    this._cancelled = false
    // 已在录音才能 stop；否则交给 onStart 里的 _stopRequested 处理
    if (this._recorder && this._recording) this._recorder.stop()
  },

  cancelRecord() {
    this._stopRequested = true
    this._cancelled = true
    if (this._recorder && this._recording) this._recorder.stop()
    this.setData({ recording: false })
  },

  async _handleRecordStop(res) {
    this.setData({ recording: false })
    if (this._cancelled || !res || !res.tempFilePath) return
    if ((res.duration || 0) < 1000) {
      wx.showToast({ title: '说话时间太短', icon: 'none' })
      return
    }

    wx.showLoading({ title: '发送中...' })
    try {
      const fileID = await uploadFile(res.tempFilePath, 'chat')
      await this._sendMsg({
        type: 'voice',
        mediaUrl: fileID,
        content: '[语音]',
        duration: Math.round((res.duration || 1000) / 1000)
      })
    } finally {
      wx.hideLoading()
    }
  },

  noop() {},

  onBubbleLongPress(e) {
    const { msg, x, y } = e.detail
    if (!msg || msg.recalled) return
    const winInfo = wx.getWindowInfo ? wx.getWindowInfo() : { windowWidth: 375, windowHeight: 667 }
    const menuW = 160
    const menuH = 200
    let menuX = Math.min(Math.max(8, x - menuW / 2), winInfo.windowWidth - menuW - 8)
    let menuY = y - menuH - 10
    if (menuY < 60) menuY = y + 20
    const canCopy = msg.type === 'text' || msg.type === 'emoji'
    this.setData({
      menuShow: true, menuX, menuY, menuMsg: msg, menuCanCopy: canCopy,
      showEmoji: false, showExtra: false
    })
  },

  closeMenu() {
    this.setData({ menuShow: false, menuMsg: null })
  },

  menuCopy() {
    const msg = this.data.menuMsg
    if (msg && msg.content) wx.setClipboardData({ data: msg.content })
    this.closeMenu()
  },

  menuQuote() {
    this.setData({ quotingMsg: this.data.menuMsg })
    this.closeMenu()
  },

  menuMultiSelect() {
    const msg = this.data.menuMsg
    this.closeMenu()
    if (msg) this._enterMultiSelect(msg._id)
  },

  menuDelete() {
    const msg = this.data.menuMsg
    this.closeMenu()
    if (msg) this._deleteMessage(msg._id)
  },

  mergeSelected() {
    const ids = this.data.selectedIds
    if (ids.length < 2) return
    const msgs = this.data.messages.filter(m => ids.indexOf(m._id) !== -1)
    const items = msgs.map(m => ({
      senderName: m.senderId === this.data.myOpenid ? '我' : '对方',
      content: m.content || `[${m.type}]`,
      type: m.type
    }))
    this._sendMsg({ type: 'merged', content: `[合并消息 ${items.length}条]`, mergedItems: items })
    this.setData({ multiSelect: false, selectedIds: [] })
  },

  onOpenMerged(e) {
    const msg = e.detail.msg
    if (msg && msg.type === 'merged' && msg.mergedItems) {
      this.setData({ mergedDetail: { items: msg.mergedItems } })
    }
  },

  closeMergedDetail() {
    this.setData({ mergedDetail: null })
  },

  onBubbleSelect(e) {
    const { msgId } = e.detail
    const ids = [...this.data.selectedIds]
    const idx = ids.indexOf(msgId)
    if (idx === -1) ids.push(msgId)
    else ids.splice(idx, 1)
    this.setData({
      selectedIds: ids,
      messages: this.data.messages.map(m => ({ ...m, selected: ids.indexOf(m._id) !== -1 }))
    })
  },

  _enterMultiSelect(firstId) {
    const ids = firstId ? [firstId] : []
    this.setData({
      multiSelect: true,
      selectedIds: ids,
      messages: this.data.messages.map(m => ({ ...m, selected: ids.indexOf(m._id) !== -1 })),
      showEmoji: false,
      showExtra: false
    })
  },

  exitMultiSelect() {
    this.setData({
      multiSelect: false,
      selectedIds: [],
      messages: this.data.messages.map(m => ({ ...m, selected: false }))
    })
  },

  deleteSelected() {
    if (this.data.selectedIds.length === 0) return
    wx.showModal({
      title: '确认删除',
      content: `删除选中的 ${this.data.selectedIds.length} 条消息？`,
      success: res => {
        if (!res.confirm) return
        const ids = [...this.data.selectedIds]
        ids.forEach(id => { this._removeMessageDoc(id) })
        const messages = this._processMessages(this.data.messages.filter(m => ids.indexOf(m._id) === -1))
        this.setData({ messages, multiSelect: false, selectedIds: [] })
      }
    })
  },

  _recallMessage(msg) {
    // 管理员撤回的可能是用户发的消息（非本人创建，客户端改不了），走云函数
    const op = app.globalData.isAdmin
      ? callFn('adminChat', { action: 'recallMessage', messageId: msg._id }).then(r => { if (!r || !r.success) throw new Error('fail') })
      : db.collection('messages').doc(msg._id).update({ data: { recalled: true } })
    op.then(() => {
      const messages = this.data.messages.map(m =>
        m._id === msg._id ? { ...m, recalled: true } : m
      )
      this.setData({ messages })
    }).catch(() => {
      wx.showToast({ title: '撤回失败', icon: 'none' })
    })
  },

  // 删除单条消息：管理员走云函数（可删任意消息），用户客户端删自己的
  _removeMessageDoc(msgId) {
    if (app.globalData.isAdmin) {
      return callFn('adminChat', { action: 'deleteMessage', messageId: msgId }).catch(() => {})
    }
    return db.collection('messages').doc(msgId).remove().catch(() => {})
  },

  _deleteMessage(msgId) {
    wx.showModal({
      title: '确认删除',
      content: '删除后不可恢复',
      success: res => {
        if (!res.confirm) return
        this._removeMessageDoc(msgId)
        const messages = this._processMessages(this.data.messages.filter(m => m._id !== msgId))
        this.setData({ messages })
      }
    })
  }
})
