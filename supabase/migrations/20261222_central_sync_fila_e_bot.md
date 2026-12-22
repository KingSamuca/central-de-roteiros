Migração aplicada no Supabase em 22/12/2026 (central_sync_fila_e_bot):
- kgd_rot_norm, kgd_rot_achar: acham o roteiro da Central pelo canal + número ou pelo começo do título.
- gatilho em kgd_bot_entregas: grava data.edicao (status, editor, horários, tempo, link) e sobe a etapa para Edição/Agendado/Postado.
- gatilhos em kgd_queue_board_cards e kgd_queue_jobs: gravam data.fila (etapa da Fila, PC, fase e % do trabalho), só quando muda de verdade.
