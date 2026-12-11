import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  INITIAL_BARBER_PROFILES,
  computeBarberRanking,
  computeBarberStats,
  formatStars,
} from './barber-profiles';
import { BarberProfilesShowcase } from './BarberProfilesShowcase';

afterEach(cleanup);

describe('barber-profiles ranking engine', () => {
  it('computes average rating, review count, and sorts barbers from #1 to #N', () => {
    const ranked = computeBarberRanking(INITIAL_BARBER_PROFILES);
    expect(ranked[0]?.rank).toBe(1);
    expect(ranked[0]?.name).toBe('Mateo R.');
    expect(ranked[0]?.averageRating).toBe(5);
    expect(ranked[1]?.rank).toBe(2);
    expect(ranked[2]?.rank).toBe(3);

    const emptyStats = computeBarberStats({
      ...INITIAL_BARBER_PROFILES[0]!,
      reviews: [],
    });
    expect(emptyStats).toEqual({ averageRating: 0, reviewCount: 0 });
    expect(formatStars(4.8)).toBe('★★★★★');
    expect(formatStars(3)).toBe('★★★☆☆');
  });
});

describe('BarberProfilesShowcase', () => {
  it('renders barber profiles with specialization, characteristics, ranking, and allows posting a live review', () => {
    const onSelect = vi.fn();
    render(
      <BarberProfilesShowcase locale="es" selectedBarberName={null} onSelectBarber={onSelect} />,
    );

    expect(
      screen.getByRole('heading', { level: 2, name: /Ranking de barberos/i }),
    ).toBeInTheDocument();
    expect(screen.getAllByText(/Fade clásico & navaja tradicional/i).length).toBeGreaterThanOrEqual(
      1,
    );
    expect(screen.getByText('8 años de experiencia')).toBeInTheDocument();

    // Select a barber
    const chooseButtons = screen.getAllByRole('button', { name: 'Elegir barbero' });
    fireEvent.click(chooseButtons[0]!);
    expect(onSelect).toHaveBeenCalledWith('Mateo R.');

    // View reviews for another barber
    const reviewButtons = screen.getAllByRole('button', { name: 'Ver reseñas' });
    fireEvent.click(reviewButtons[1]!);
    expect(
      screen.getByRole('heading', { level: 3, name: /Reseñas de Sofía G\./i }),
    ).toBeInTheDocument();

    // Post a new review and verify live update
    fireEvent.change(screen.getByLabelText('Barbero a calificar'), {
      target: { value: 'barber-carlos' },
    });
    fireEvent.click(screen.getByRole('button', { name: '5 estrellas' }));
    fireEvent.change(screen.getByPlaceholderText('Ej. Roberto Díaz'), {
      target: { value: 'Roberto Díaz' },
    });
    fireEvent.change(screen.getByPlaceholderText(/Cuéntanos qué tal/i), {
      target: { value: 'Excelente perfilado de barba y trato de primera.' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Publicar reseña' }));

    expect(screen.getByText(/Tu reseña para Carlos V\. actualizó el ranking/i)).toBeInTheDocument();
    expect(
      screen.getByText('Excelente perfilado de barba y trato de primera.'),
    ).toBeInTheDocument();
  });

  it('renders cleanly in English', () => {
    render(
      <BarberProfilesShowcase
        locale="en"
        selectedBarberName="Mateo R."
        onSelectBarber={() => undefined}
      />,
    );
    expect(
      screen.getByRole('heading', { level: 2, name: /Barber ranking, specialties & reviews/i }),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Selected barber' })).toBeInTheDocument();
  });
});
