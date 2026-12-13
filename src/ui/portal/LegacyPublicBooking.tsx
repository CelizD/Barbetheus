'use client';

import { useState } from 'react';
import type { PublicPortalCatalog } from '@/modules/core';
import { MvpPublicBooking } from './MvpPublicBooking';

export function LegacyPublicBooking({
  catalog,
  eligibleIds,
  kiosk = false,
}: {
  catalog: PublicPortalCatalog;
  eligibleIds: readonly string[];
  kiosk?: boolean;
}) {
  const eligible = catalog.branches.filter((branch) => eligibleIds.includes(branch.id));
  const [branchId, setBranchId] = useState(eligible[0]?.id ?? '');
  const selected = eligible.find((branch) => branch.id === branchId);
  return (
    <div className="bt-stack">
      <section className="bt-shell bt-card">
        <label className="bt-field">
          <span className="bt-label">Sucursal</span>
          <select
            className="bt-input"
            value={branchId}
            onChange={(e) => setBranchId(e.target.value)}
          >
            {eligible.map((branch) => (
              <option key={branch.id} value={branch.id}>
                {branch.name}
              </option>
            ))}
          </select>
        </label>
      </section>
      {selected && (
        <MvpPublicBooking
          key={selected.id}
          slug={catalog.tenantSlug}
          name={catalog.branding.displayName}
          branding={catalog.branding}
          policy={catalog.branding.bookingPolicyText}
          timeZone={selected.timeZone}
          branchId={selected.id}
          services={catalog.services.filter((service) => service.branchIds.includes(selected.id))}
          kiosk={kiosk}
        />
      )}
    </div>
  );
}
