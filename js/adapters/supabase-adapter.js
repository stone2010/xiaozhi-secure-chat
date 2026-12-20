/**
 * Supabase Backend Adapter (Placeholder-ready for plug-and-play setup)
 *
 * Uses Supabase REST + dynamic ESM import of @supabase/supabase-js from CDN
 * only when the user enables Supabase mode and provides URL + Anon Key.
 * Keeps the static GitHub Pages build zero-dependency and fast when in Demo mode.
 */

export class SupabaseAdapter {
  constructor() {
    this.client = null;
    this.channel = null;
    this.connected = false;
  }

  async connect({ supabaseUrl, supabaseKey, roomId, onMessage, onCallSignal }) {
    this.disconnect();
    if (!supabaseUrl || !supabaseKey) {
      throw new Error("请先填写 Supabase Project URL 和 Anon Key");
    }

    const { createClient } = await import(
      "https://esm.sh/@supabase/supabase-js@2"
    );

    this.client = createClient(supabaseUrl.trim(), supabaseKey.trim());
    this.roomId = roomId || "main-room";

    // Subscribe to Realtime Postgres inserts & call signaling broadcast
    this.channel = this.client
      .channel(`room:${this.roomId}`)
      .on(
        "postgres_changes",
        {
          event: "INSERT",
          schema: "public",
          table: "messages",
          filter: `room_id=eq.${this.roomId}`,
        },
        (payload) => {
          if (payload?.new) onMessage?.(payload.new);
        }
      )
      .on("broadcast", { event: "call_signal" }, (payload) => {
        if (payload?.payload) onCallSignal?.(payload.payload);
      })
      .subscribe((status) => {
        this.connected = status === "SUBSCRIBED";
      });

    // Wait briefly for the channel so callers don't send before Realtime is ready.
    const started = Date.now();
    while (!this.connected && Date.now() - started < 6000) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }

    return this.fetchRecentMessages();
  }

  async fetchRecentMessages(limit = 60) {
    if (!this.client) return [];
    const { data, error } = await this.client
      .from("messages")
      .select("*")
      .eq("room_id", this.roomId)
      .order("created_at", { ascending: true })
      .limit(limit);
    if (error) throw error;
    return data || [];
  }

  async sendMessage(envelope) {
    if (!this.client) throw new Error("Supabase 未连接");
    const { data, error } = await this.client
      .from("messages")
      .insert([envelope])
      .select()
      .single();
    if (error) throw error;
    return data;
  }

  async sendCallSignal(signalEnvelope) {
    if (!this.channel) return;
    await this.channel.send({
      type: "broadcast",
      event: "call_signal",
      payload: signalEnvelope,
    });
  }

  disconnect() {
    if (this.channel && this.client) {
      this.client.removeChannel(this.channel);
    }
    this.channel = null;
    this.client = null;
    this.connected = false;
  }
}
