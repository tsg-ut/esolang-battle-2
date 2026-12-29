import {
  type BoardConfig,
  type BoardType,
  type CrossGridBoardConfig,
  type RankingTableBoardConfig,
  type TeamTargetBoardConfig,
} from '@esolang-battle/common';

const defined = (ids: (number | undefined)[]) => ids.filter((id) => id !== undefined);

/** 盤面の設定が参照しているチームと問題の ID */
export function getBoardReferences(type: BoardType, config: BoardConfig) {
  const startingTeams =
    'startingPositions' in config ? Object.keys(config.startingPositions ?? {}).map(Number) : [];

  switch (type) {
    case 'GRID':
    case 'HONEYCOMB':
      return { teamIds: startingTeams, problemIds: [] };
    case 'CROSS_GRID':
      return { teamIds: startingTeams, problemIds: (config as CrossGridBoardConfig).problemIds };
    case 'TEAM_TARGET': {
      const cells = Object.values((config as TeamTargetBoardConfig).cells);
      return {
        teamIds: defined(cells.map((cell) => cell.teamId)),
        problemIds: defined(cells.map((cell) => cell.problemId)),
      };
    }
    case 'RANKING_TABLE': {
      const { teams, problemId } = config as RankingTableBoardConfig;
      return { teamIds: teams.map((team) => team.teamId), problemIds: defined([problemId]) };
    }
  }
}
