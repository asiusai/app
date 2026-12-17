package ai.asius.app.core

import kotlinx.coroutines.*
import kotlinx.coroutines.channels.Channel
import okhttp3.*
import org.json.JSONObject
import java.security.MessageDigest

/** Main-thread room routing. Authentication and encryption remain native. */
class RelayLink(private val scope: CoroutineScope, private val http: OkHttpClient, private val identity: SessionCrypto, private val url: String) {
    var onMessage: (suspend (JSONObject) -> Unit)? = null
    var onClose: ((String, String?) -> Unit)? = null
    private class Room(val invitation: String?, val handoff: Boolean) {
        lateinit var socket: WebSocket
        val opening = CompletableDeferred<Unit>()
        val incoming = Channel<String>(64)
        var ready = false; var sequence = 0L
        val members = mutableMapOf<String, String>()
        var job: Job? = null
    }
    private val rooms = mutableMapOf<String, Room>()
    fun connected(peer: String) = rooms[peer]?.ready == true
    fun canSend(peer: String) = connected(peer) || rooms[identity.publicKey]?.let { it.ready && it.members.containsKey(peer) } == true
    suspend fun join(peer: String, invitation: String? = null, handoff: Boolean = false) {
        rooms[peer]?.let { if (it.invitation == invitation && it.handoff == handoff) { it.opening.await(); return } }
        leave(peer)
        val room = Room(invitation, handoff); rooms[peer] = room
        val admission = invitation?.let { MessageDigest.getInstance("SHA-256").digest(it.toByteArray()).joinToString("") { b -> "%02x".format(b) } } ?: ""
        room.socket = http.newWebSocket(Request.Builder().url("${url.trimEnd('/')}${if (handoff) "/v1/pairing/$peer/${identity.publicKey}" else "/v1/devices/$peer/relay/${identity.publicKey}"}").build(), object : WebSocketListener() {
            override fun onMessage(socket: WebSocket, text: String) { scope.launch {
                if (rooms[peer] !== room) return@launch
                if (text.length > 300000 || !room.incoming.trySend(text).isSuccess) leave(peer, "Relay receive queue is full")
            } }
            override fun onFailure(socket: WebSocket, error: Throwable, response: Response?) { scope.launch { if (rooms[peer] === room) leave(peer, error.message) } }
            override fun onClosed(socket: WebSocket, code: Int, reason: String) { scope.launch { if (rooms[peer] === room) leave(peer, reason) } }
            override fun onClosing(socket: WebSocket, code: Int, reason: String) { socket.close(code, reason) }
        })
        room.job = scope.launch {
            var signing = false
            try {
                for (text in room.incoming) {
                    val body = JSONObject(text)
                    if (!room.ready) {
                        if (body.optString("type") == "challenge" && !signing) {
                            signing = true
                            val proof = "asius-room-auth-pq-v1\n$peer\n${identity.publicKey}\n${body.getString("challenge")}\n$admission"
                            room.socket.send(JSONObject().put("type", "authenticate").put("key", identity.signingPublicKey).put("signature", SessionCrypto.b64(identity.sign(proof.toByteArray()))).apply { if (admission.isNotEmpty()) put("admission", admission) }.toString())
                        } else if (body.optString("type") == "ready" && signing) { room.ready = true; room.opening.complete(Unit) }
                        else error("Room authentication failed")
                        continue
                    }
                    when (body.optString("type")) {
                        "join" -> {
                            check(peer == identity.publicKey)
                            val accept = invitation != null && body.optString("admission") == admission && room.members.isEmpty()
                            if (accept) room.members[body.getString("from")] = body.getString("connection")
                            room.socket.send(JSONObject().put("type", if (accept) "admit" else "remove").put("connection", body.getString("connection")).put("sequence", ++room.sequence).toString())
                        }
                        "leave" -> { if (room.members[body.optString("from")] == body.optString("connection")) { room.members.remove(body.getString("from")); onClose?.invoke(body.getString("from"), null) } }
                        "error" -> { onMessage?.invoke(body) }
                        else -> {
                            val from = body.getString("from")
                            check(if (peer == identity.publicKey) room.members[from] == body.optString("connection") else from == peer) { "Unexpected room sender" }
                            try { onMessage?.invoke(body) } finally {
                                if (body.has("delivery")) room.socket.send(JSONObject().put("type", "ack").put("delivery", body.getLong("delivery")).toString())
                            }
                        }
                    }
                }
            } catch (error: Exception) { if (rooms[peer] === room) leave(peer, error.message) }
        }
        try { withTimeout(15000) { room.opening.await() } }
        catch (error: Exception) { if (rooms[peer] === room) leave(peer, error.message); throw error }
    }
    fun send(body: JSONObject): Boolean {
        val to = body.getString("to")
        val room = rooms[to] ?: rooms[identity.publicKey] ?: return false
        if (!room.ready || room.socket.queueSize() > 1024 * 1024) return false
        if (room === rooms[identity.publicKey]) body.put("connection", room.members[to] ?: return false)
        body.put("sequence", ++room.sequence)
        return room.socket.send(body.toString())
    }
    fun leave(peer: String, error: String? = null) {
        val room = rooms.remove(peer) ?: return
        room.opening.completeExceptionally(IllegalStateException(error ?: "Room closed")); room.incoming.close(); room.job?.cancel(); room.socket.cancel()
        for (member in room.members.keys) onClose?.invoke(member, error)
        onClose?.invoke(peer, error)
    }
    fun close() { for (peer in rooms.keys.toList()) leave(peer) }
}
