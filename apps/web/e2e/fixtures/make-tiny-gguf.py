"""Writes tiny-llama.gguf: a real llama-architecture GGUF (2 layers, 64-dim, byte-fallback SentencePiece vocab, random F16 weights,
fixed seed). It is not a useful model — it exists so the e2e test can upload a genuine GGUF and have llama.cpp (wllama) load it and
generate tokens under the production CSP. Regenerate with:  pip install gguf numpy && python make-tiny-gguf.py"""
import numpy as np, gguf, os
rng = np.random.default_rng(1234)
E, L, H, FF, CTX = 64, 2, 4, 128, 512
tokens = ["<unk>", "<s>", "</s>"] + [f"<0x{b:02X}>" for b in range(256)] + ["▁the", "▁a", "▁game", "▁app", "▁hello", "▁world", "▁cube", "▁scene"]
types = [2, 3, 3] + [6] * 256 + [1] * 8
scores = [0.0] * 259 + [-float(i) for i in range(8)]
V = len(tokens)
w = gguf.GGUFWriter(os.path.join(os.path.dirname(os.path.abspath(__file__)), "tiny-llama.gguf"), "llama")
w.add_name("OmniForge tiny test llama")
w.add_context_length(CTX); w.add_embedding_length(E); w.add_block_count(L); w.add_feed_forward_length(FF)
w.add_head_count(H); w.add_head_count_kv(H); w.add_layer_norm_rms_eps(1e-5); w.add_rope_dimension_count(E // H); w.add_file_type(1)
w.add_tokenizer_model("llama"); w.add_token_list(tokens); w.add_token_scores(scores); w.add_token_types(types)
w.add_unk_token_id(0); w.add_bos_token_id(1); w.add_eos_token_id(2); w.add_add_bos_token(True)
w.add_chat_template("{% for m in messages %}<|{{ m['role'] }}|>{{ m['content'] }}\n{% endfor %}{% if add_generation_prompt %}<|assistant|>{% endif %}")
r = lambda *s: (rng.standard_normal(s) * 0.05).astype(np.float16)
# Every embedding carries a large constant in dimension 0, so the final hidden state always points the same way there; the
# output rows of the byte tokens 0x80-0xFF get a strongly negative weight in that dimension. Random weights would otherwise
# sometimes sample a lone byte >= 0x80, which is not valid UTF-8 and which llama.cpp refuses to put into its JSON reply.
emb = r(V, E); emb[:, 0] = 1.0
w.add_tensor("token_embd.weight", emb)
for i in range(L):
    p = f"blk.{i}."
    w.add_tensor(p + "attn_norm.weight", np.ones(E, np.float32))
    for t in ("attn_q", "attn_k", "attn_v", "attn_output"): w.add_tensor(p + t + ".weight", r(E, E))
    w.add_tensor(p + "ffn_norm.weight", np.ones(E, np.float32))
    w.add_tensor(p + "ffn_gate.weight", r(FF, E)); w.add_tensor(p + "ffn_up.weight", r(FF, E)); w.add_tensor(p + "ffn_down.weight", r(E, FF))
w.add_tensor("output_norm.weight", np.ones(E, np.float32))
out = r(V, E); out[3 + 0x80 : 3 + 256, 0] = -4.0
w.add_tensor("output.weight", out)
w.write_header_to_file(); w.write_kv_data_to_file(); w.write_tensors_to_file(); w.close()
