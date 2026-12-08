const { SlashCommandBuilder, EmbedBuilder, MessageFlags } = require('discord.js');
const { formatDuration } = require('../utils/embeds');
const { playbackHistory } = require('../utils/playbackHistory');
const logger = require('../utils/logger');

const PAGE_SIZE = 15;

function formatWhen(playedAt) {
    const date = new Date(playedAt);
    if (Number.isNaN(date.getTime())) return '';
    return date.toLocaleString('en-GB', {
        day: '2-digit',
        month: 'short',
        hour: '2-digit',
        minute: '2-digit',
    });
}

module.exports = {
    data: new SlashCommandBuilder()
        .setName('history')
        .setDescription('Shows songs this server played recently.'),
    async execute(interaction) {
        const { client } = interaction;
        const lang = client.defaultLanguage;
        const t = (key, ...args) => client.languageManager.get(lang, key, ...args);

        logger.cmd(`/history by ${interaction.user.tag} in #${interaction.channel.name} (Guild: ${interaction.guild.name})`);

        const saved = playbackHistory.list(interaction.guild.id);
        const entries = saved.slice(0, PAGE_SIZE);
        if (!entries.length) {
            return interaction.reply({ content: t('HISTORY_EMPTY'), flags: MessageFlags.Ephemeral });
        }

        const lines = entries.map((entry, index) => {
            const title = entry.uri ? `[${entry.title}](${entry.uri})` : entry.title;
            const artist = entry.author ? ` — ${entry.author}` : '';
            const duration = entry.durationMs > 0 ? ` · ${formatDuration(entry.durationMs)}` : '';
            const when = formatWhen(entry.playedAt);
            return `${index + 1}. ${title}${artist}${duration}${when ? ` · ${when}` : ''}`;
        });

        const embed = new EmbedBuilder()
            .setColor(0x0099FF)
            .setTitle(t('HISTORY_TITLE'))
            .setDescription(lines.join('\n').slice(0, 4000))
            .setFooter({ text: t('HISTORY_FOOTER', saved.length) });

        return interaction.reply({ embeds: [embed], flags: MessageFlags.Ephemeral });
    },
};
